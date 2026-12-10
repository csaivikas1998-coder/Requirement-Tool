-- Phase 2: traceability links, suspect links, baselines.
-- Forward-only. Adds tables only; no Phase 1 table or row is changed.

-- ---------------------------------------------------------------- system user

-- Actor for automatic changes (for example seeding default link types into
-- projects created before Phase 2). Its subject is not of the "issuer|sub" form
-- any token can produce, so nobody can sign in as it.
INSERT INTO users (subject, username, display_name) VALUES ('rm:system', 'system', 'System')
ON CONFLICT (subject) DO NOTHING;

-- ---------------------------------------------------------------- link types

CREATE TABLE link_types (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id                uuid NOT NULL REFERENCES projects(id),
  key                       text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name                      text NOT NULL,          -- forward: source "satisfies" target
  reverse_name              text NOT NULL,          -- reverse: target "satisfied by" source
  description               text,
  suspect_on_source_change  boolean NOT NULL DEFAULT true,
  suspect_on_target_change  boolean NOT NULL DEFAULT true,
  retired                   boolean NOT NULL DEFAULT false,
  version_number            integer NOT NULL DEFAULT 1,
  created_at                timestamptz NOT NULL DEFAULT now(),
  created_by                uuid NOT NULL REFERENCES users(id),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, key)
);
CREATE TRIGGER link_types_no_delete BEFORE DELETE ON link_types FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

CREATE FUNCTION rm_link_types_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key <> OLD.key OR NEW.project_id <> OLD.project_id OR NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'link type key and project are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER link_types_guard BEFORE UPDATE ON link_types FOR EACH ROW EXECUTE FUNCTION rm_link_types_guard();

-- ---------------------------------------------------------------- links

CREATE TABLE links (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id           uuid NOT NULL REFERENCES projects(id),
  link_type_id         uuid NOT NULL REFERENCES link_types(id),
  source_id            uuid NOT NULL REFERENCES artifacts(id),
  target_id            uuid NOT NULL REFERENCES artifacts(id),
  -- Each end as of creation or the last suspect review.
  source_version_id    uuid NOT NULL REFERENCES artifact_versions(id),
  source_content_hash  char(64) NOT NULL,
  target_version_id    uuid NOT NULL REFERENCES artifact_versions(id),
  target_content_hash  char(64) NOT NULL,
  is_suspect           boolean NOT NULL DEFAULT false,
  suspect_since        timestamptz,
  version_number       integer NOT NULL DEFAULT 1 CHECK (version_number >= 1),  -- ETag
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid NOT NULL REFERENCES users(id),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid NOT NULL REFERENCES users(id),
  deleted_at           timestamptz,
  deleted_by           uuid REFERENCES users(id),
  CHECK (source_id <> target_id),
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  CHECK (is_suspect = (suspect_since IS NOT NULL))
);
-- Section 6.5: links are indexed in both directions.
CREATE INDEX links_source ON links (source_id, link_type_id) WHERE deleted_at IS NULL;
CREATE INDEX links_target ON links (target_id, link_type_id) WHERE deleted_at IS NULL;
CREATE INDEX links_project_suspect ON links (project_id) WHERE deleted_at IS NULL AND is_suspect;
CREATE UNIQUE INDEX links_unique_live ON links (source_id, target_id, link_type_id) WHERE deleted_at IS NULL;
CREATE TRIGGER links_no_delete BEFORE DELETE ON links FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

CREATE FUNCTION rm_links_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id OR NEW.link_type_id <> OLD.link_type_id
       OR NEW.source_id <> OLD.source_id OR NEW.target_id <> OLD.target_id
       OR NEW.created_at <> OLD.created_at OR NEW.created_by <> OLD.created_by THEN
      RAISE EXCEPTION 'link identity (ends, type, project, creation) is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'deleted links cannot be changed' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.version_number <> OLD.version_number + 1 THEN
      RAISE EXCEPTION 'link version_number must advance by one on every change' USING ERRCODE = 'restrict_violation';
    END IF;
    -- Clearing a suspect flag must re-point the link at both ends' current versions.
    IF OLD.is_suspect AND NOT NEW.is_suspect AND NOT EXISTS (
      SELECT 1 FROM artifacts s, artifacts t
      WHERE s.id = NEW.source_id AND t.id = NEW.target_id
        AND s.current_version_id = NEW.source_version_id AND t.current_version_id = NEW.target_version_id
    ) THEN
      RAISE EXCEPTION 'a suspect link can only be cleared against both ends'' current versions' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM artifacts s, artifacts t, link_types lt
    WHERE s.id = NEW.source_id AND t.id = NEW.target_id AND lt.id = NEW.link_type_id
      AND s.project_id = NEW.project_id AND t.project_id = NEW.project_id AND lt.project_id = NEW.project_id
  ) THEN
    RAISE EXCEPTION 'link ends and type must belong to the link''s project' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM artifact_versions WHERE id = NEW.source_version_id AND artifact_id = NEW.source_id)
     OR NOT EXISTS (SELECT 1 FROM artifact_versions WHERE id = NEW.target_version_id AND artifact_id = NEW.target_id) THEN
    RAISE EXCEPTION 'tracked versions must be versions of the linked artifacts' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER links_guard BEFORE INSERT OR UPDATE ON links FOR EACH ROW EXECUTE FUNCTION rm_links_guard();

-- ---------------------------------------------------------------- baselines

CREATE TABLE baselines (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id               uuid NOT NULL REFERENCES projects(id),
  document_id              uuid NOT NULL REFERENCES documents(id),
  name                     text NOT NULL,
  description              text,
  document_title           text NOT NULL,
  document_version_number  integer NOT NULL,
  node_count               integer NOT NULL,
  link_count               integer NOT NULL,
  snapshot_hash            char(64) NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid NOT NULL REFERENCES users(id),
  UNIQUE (document_id, name)
);
CREATE INDEX baselines_project ON baselines (project_id, created_at);

CREATE TABLE baseline_nodes (
  baseline_id          uuid NOT NULL REFERENCES baselines(id),
  node_id              uuid NOT NULL REFERENCES document_nodes(id),
  parent_node_id       uuid REFERENCES document_nodes(id),
  artifact_id          uuid NOT NULL REFERENCES artifacts(id),
  artifact_version_id  uuid NOT NULL REFERENCES artifact_versions(id),
  rank                 text COLLATE "C" NOT NULL,
  position             integer NOT NULL,     -- depth-first outline order, 0-based
  depth                integer NOT NULL,
  outline              text NOT NULL,
  PRIMARY KEY (baseline_id, node_id),
  UNIQUE (baseline_id, position)
);

CREATE TABLE baseline_links (
  baseline_id        uuid NOT NULL REFERENCES baselines(id),
  link_id            uuid NOT NULL REFERENCES links(id),
  link_type_id       uuid NOT NULL REFERENCES link_types(id),
  source_id          uuid NOT NULL REFERENCES artifacts(id),
  target_id          uuid NOT NULL REFERENCES artifacts(id),
  source_version_id  uuid NOT NULL REFERENCES artifact_versions(id),
  target_version_id  uuid NOT NULL REFERENCES artifact_versions(id),
  is_suspect         boolean NOT NULL,
  PRIMARY KEY (baseline_id, link_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['baselines', 'baseline_nodes', 'baseline_links'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION rm_append_only()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION rm_append_only()', t || '_no_truncate', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['link_types', 'links'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION rm_no_hard_delete()', t || '_no_truncate', t);
  END LOOP;
END $$;
