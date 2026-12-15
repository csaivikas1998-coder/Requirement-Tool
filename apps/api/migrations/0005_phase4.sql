-- Phase 4: Interoperability & V&V.
--   * Test runs (V&V): runs, their planned test cases, and append-only results
--     pinned to the exact artifact version that was executed.
--   * Integrations: project API tokens (CI / scripts), outgoing webhooks fed from
--     the audit log (an outbox: only committed events are ever delivered), inbound
--     Git push hooks, and external references (commits, PRs, builds) on items.
--   * ReqIF: the external IDENTIFIER of every exchanged item, plus an extension
--     bag holding attributes the project schema has no place for, so a round trip
--     is lossless (Section 6.6).
-- Variants and branching come in a later migration.

-- ------------------------------------------------------------------ test runs
CREATE TABLE test_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id),
  number       integer NOT NULL CHECK (number >= 1),
  name         text NOT NULL,
  description  text,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  source       text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ci')),
  ci           jsonb,
  baseline_id  uuid REFERENCES baselines(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid NOT NULL REFERENCES users(id),
  closed_at    timestamptz,
  closed_by    uuid REFERENCES users(id),
  UNIQUE (project_id, number),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE TRIGGER test_runs_no_delete BEFORE DELETE ON test_runs FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

-- A closed run is final: it cannot be reopened or edited.
CREATE FUNCTION rm_test_runs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'test run % is closed and cannot be changed', OLD.number USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.project_id <> OLD.project_id OR NEW.number <> OLD.number OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a test run''s identity cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER test_runs_guard BEFORE UPDATE ON test_runs FOR EACH ROW EXECUTE FUNCTION rm_test_runs_guard();

-- The test cases a run plans to execute (its scope). Fixed once added.
CREATE TABLE test_run_cases (
  run_id      uuid NOT NULL REFERENCES test_runs(id),
  artifact_id uuid NOT NULL REFERENCES artifacts(id),
  added_at    timestamptz NOT NULL DEFAULT now(),
  added_by    uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (run_id, artifact_id)
);
CREATE TRIGGER test_run_cases_immutable BEFORE UPDATE OR DELETE ON test_run_cases FOR EACH ROW EXECUTE FUNCTION rm_immutable();

-- Results are evidence: append-only. Re-recording adds a newer row; the latest wins.
CREATE TABLE test_results (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects(id),
  run_id              uuid NOT NULL REFERENCES test_runs(id),
  artifact_id         uuid NOT NULL REFERENCES artifacts(id),
  artifact_version_id uuid NOT NULL REFERENCES artifact_versions(id),
  result              text NOT NULL CHECK (result IN ('Pass', 'Fail', 'Blocked', 'Not Run')),
  notes               text,
  duration_ms         integer CHECK (duration_ms >= 0),
  external_ref        text,
  recorded_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by         uuid NOT NULL REFERENCES users(id)
);
CREATE INDEX test_results_run ON test_results (run_id, artifact_id, recorded_at DESC);
CREATE INDEX test_results_artifact ON test_results (artifact_id, recorded_at DESC);
CREATE TRIGGER test_results_immutable BEFORE UPDATE OR DELETE ON test_results FOR EACH ROW EXECUTE FUNCTION rm_immutable();
CREATE TRIGGER test_results_no_truncate BEFORE TRUNCATE ON test_results FOR EACH STATEMENT EXECUTE FUNCTION rm_append_only();

-- A result must be for the run's project, pin a version of that very artifact, and
-- the run must still be open.
CREATE FUNCTION rm_test_results_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r test_runs%ROWTYPE;
BEGIN
  SELECT * INTO r FROM test_runs WHERE id = NEW.run_id;
  IF r.status <> 'open' THEN
    RAISE EXCEPTION 'test run % is closed: results can no longer be recorded', r.number USING ERRCODE = 'restrict_violation';
  END IF;
  IF r.project_id <> NEW.project_id THEN
    RAISE EXCEPTION 'test result and run belong to different projects' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM artifact_versions v WHERE v.id = NEW.artifact_version_id AND v.artifact_id = NEW.artifact_id) THEN
    RAISE EXCEPTION 'test result must pin a version of the same artifact' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER test_results_check BEFORE INSERT ON test_results FOR EACH ROW EXECUTE FUNCTION rm_test_results_check();

-- ------------------------------------------------------------- API tokens
-- A token acts as its own service user, a member of exactly one project with a
-- role no higher than author. Only the SHA-256 of the secret is stored.
CREATE TABLE api_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects(id),
  user_id       uuid NOT NULL UNIQUE REFERENCES users(id),
  name          text NOT NULL,
  token_prefix  text NOT NULL,
  token_hash    char(64) NOT NULL UNIQUE,
  role          text NOT NULL CHECK (role IN ('author', 'reviewer', 'viewer')),
  expires_at    timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid NOT NULL REFERENCES users(id),
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES users(id)
);
CREATE INDEX api_tokens_project ON api_tokens (project_id);
CREATE TRIGGER api_tokens_no_delete BEFORE DELETE ON api_tokens FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

-- --------------------------------------------------------------- webhooks
-- Outgoing webhooks read the audit log as an outbox: last_seq is how far this hook
-- has delivered. Events are only ever read after their transaction committed.
CREATE TABLE webhooks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id),
  url         text NOT NULL CHECK (url ~ '^https?://'),
  secret      text NOT NULL,
  events      text[] NOT NULL DEFAULT ARRAY['*'],
  active      boolean NOT NULL DEFAULT true,
  last_seq    bigint NOT NULL DEFAULT 0,
  version_number integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid NOT NULL REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  deleted_by  uuid REFERENCES users(id)
);
CREATE INDEX webhooks_project ON webhooks (project_id) WHERE deleted_at IS NULL;

CREATE TABLE webhook_deliveries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_id   uuid NOT NULL REFERENCES webhooks(id),
  audit_seq    bigint NOT NULL,
  event        text NOT NULL,
  ok           boolean NOT NULL,
  status_code  integer,
  error        text,
  attempts     integer NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_hook ON webhook_deliveries (webhook_id, delivered_at DESC);

-- ------------------------------------------------------- inbound Git hooks
CREATE TABLE git_integrations (
  project_id  uuid PRIMARY KEY REFERENCES projects(id),
  secret      text NOT NULL,
  repo_url    text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid NOT NULL REFERENCES users(id)
);

-- --------------------------------------------------- external references
-- Commits, pull requests, CI builds and tickets that mention an item. URLs only.
CREATE TABLE external_refs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id),
  artifact_id uuid NOT NULL REFERENCES artifacts(id),
  kind        text NOT NULL CHECK (kind IN ('commit', 'pull_request', 'build', 'issue', 'other')),
  url         text NOT NULL,
  ref         text,
  title       text,
  source      text NOT NULL CHECK (source IN ('git', 'ci', 'api', 'manual')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid NOT NULL REFERENCES users(id),
  deleted_at  timestamptz,
  deleted_by  uuid REFERENCES users(id)
);
CREATE INDEX external_refs_artifact ON external_refs (artifact_id, created_at);
-- The same commit mentioning an item twice (or a re-sent hook) is recorded once.
CREATE UNIQUE INDEX external_refs_unique ON external_refs (artifact_id, kind, url) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------- ReqIF
-- The ReqIF IDENTIFIER an item is exchanged under. Imported identifiers are kept
-- verbatim so a supplier/OEM round trip matches items instead of duplicating them.
-- Items first exported from here use "_rm-<artifact uuid>", which needs no row.
CREATE TABLE reqif_identifiers (
  project_id  uuid NOT NULL REFERENCES projects(id),
  artifact_id uuid NOT NULL REFERENCES artifacts(id),
  identifier  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, identifier),
  UNIQUE (project_id, artifact_id)
);
CREATE TRIGGER reqif_identifiers_no_delete BEFORE DELETE ON reqif_identifiers FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

-- Same for documents (SPECIFICATION identifiers) and links (SPEC-RELATION identifiers).
CREATE TABLE reqif_document_identifiers (
  project_id  uuid NOT NULL REFERENCES projects(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  identifier  text NOT NULL,
  PRIMARY KEY (project_id, identifier),
  UNIQUE (project_id, document_id)
);
CREATE TABLE reqif_link_identifiers (
  project_id  uuid NOT NULL REFERENCES projects(id),
  link_id     uuid NOT NULL REFERENCES links(id),
  identifier  text NOT NULL,
  PRIMARY KEY (project_id, identifier),
  UNIQUE (project_id, link_id)
);

-- Extension bag (Section 6.6, zero silent data loss): metadata from an imported
-- ReqIF/Word/Excel file that the project schema has no place for, per item, so
-- an export writes it back out. Latest import wins; history is in the audit log.
CREATE TABLE artifact_extensions (
  artifact_id uuid PRIMARY KEY REFERENCES artifacts(id),
  project_id  uuid NOT NULL REFERENCES projects(id),
  data        jsonb NOT NULL DEFAULT '{}',
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Files embedded in a .reqifz (images, OLE objects) referenced by an item's XHTML.
-- Stored once per content hash so a re-export reproduces the archive.
CREATE TABLE reqif_attachments (
  project_id  uuid NOT NULL REFERENCES projects(id),
  sha256      char(64) NOT NULL,
  path        text NOT NULL,
  mime_type   text,
  bytes       bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, path)
);
