-- Phase 1: core repository.
-- Forward-only migration. Integrity rules that must hold no matter which code
-- path writes (append-only history, soft delete only, immutable keys) are
-- enforced here with triggers, not only in the API.

-- ---------------------------------------------------------------- helpers

-- Append-only tables: no UPDATE, no DELETE, no TRUNCATE.
CREATE FUNCTION rm_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END $$;

-- Soft-delete tables: rows may be updated but never physically removed.
CREATE FUNCTION rm_no_hard_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are never hard-deleted: use soft delete', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

-- ---------------------------------------------------------------- users

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject       text NOT NULL UNIQUE,              -- OIDC "iss|sub"
  username      text NOT NULL,
  display_name  text,
  email         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_no_delete BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

-- ---------------------------------------------------------------- projects

CREATE TABLE projects (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text NOT NULL UNIQUE CHECK (key ~ '^[A-Z][A-Z0-9]{1,15}$'),
  name            text NOT NULL,
  description     text,
  version_number  integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  deleted_by      uuid REFERENCES users(id)
);
CREATE TRIGGER projects_no_delete BEFORE DELETE ON projects FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

CREATE FUNCTION rm_projects_immutable_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key <> OLD.key OR NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'project key and id are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER projects_immutable_key BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION rm_projects_immutable_key();

-- Membership rows are current state; every change is captured in the audit log.
CREATE TABLE project_members (
  project_id  uuid NOT NULL REFERENCES projects(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  role        text NOT NULL CHECK (role IN ('admin', 'author', 'reviewer', 'viewer')),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  granted_by  uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user ON project_members (user_id);

-- ---------------------------------------------------------------- item types (custom schemas)

CREATE TABLE item_types (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects(id),
  key             text NOT NULL CHECK (key ~ '^[A-Z][A-Za-z0-9]{0,39}$'),
  prefix          text NOT NULL CHECK (prefix ~ '^[A-Z][A-Z0-9]{0,7}$'),
  schema_version  integer NOT NULL DEFAULT 1,
  definition      jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, key),
  UNIQUE (project_id, prefix)
);
CREATE TRIGGER item_types_no_delete BEFORE DELETE ON item_types FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

CREATE FUNCTION rm_item_types_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key <> OLD.key OR NEW.prefix <> OLD.prefix OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'item type key, prefix and project are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.schema_version < OLD.schema_version THEN
    RAISE EXCEPTION 'item type schema_version cannot go backwards' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_types_guard BEFORE UPDATE ON item_types FOR EACH ROW EXECUTE FUNCTION rm_item_types_guard();

-- Every schema version is kept so old artifact versions can be read against the
-- exact schema they were written with.
CREATE TABLE item_type_versions (
  item_type_id    uuid NOT NULL REFERENCES item_types(id),
  schema_version  integer NOT NULL,
  definition      jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL REFERENCES users(id),
  PRIMARY KEY (item_type_id, schema_version)
);
CREATE TRIGGER item_type_versions_append_only BEFORE UPDATE OR DELETE ON item_type_versions FOR EACH ROW EXECUTE FUNCTION rm_append_only();
CREATE TRIGGER item_type_versions_no_truncate BEFORE TRUNCATE ON item_type_versions FOR EACH STATEMENT EXECUTE FUNCTION rm_append_only();

-- ---------------------------------------------------------------- permanent ID allocation

-- One counter per (project, prefix). Counters only move forward and artifacts are
-- never hard-deleted, so a key is never reused.
CREATE TABLE id_counters (
  project_id  uuid NOT NULL REFERENCES projects(id),
  prefix      text NOT NULL,
  last_value  bigint NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  PRIMARY KEY (project_id, prefix)
);
CREATE FUNCTION rm_id_counters_forward() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.last_value < OLD.last_value OR NEW.prefix <> OLD.prefix OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'id counters only move forward' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER id_counters_forward BEFORE UPDATE ON id_counters FOR EACH ROW EXECUTE FUNCTION rm_id_counters_forward();
CREATE TRIGGER id_counters_no_delete BEFORE DELETE ON id_counters FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

-- ---------------------------------------------------------------- artifacts and versions

CREATE TABLE artifacts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects(id),
  key                 text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{0,7}-[0-9]{4,}$'),
  item_type_id        uuid NOT NULL REFERENCES item_types(id),
  current_version_id  uuid NOT NULL,
  version_number      integer NOT NULL CHECK (version_number >= 1),   -- optimistic lock / ETag
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid NOT NULL REFERENCES users(id),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid NOT NULL REFERENCES users(id),
  deleted_at          timestamptz,
  deleted_by          uuid REFERENCES users(id),
  UNIQUE (project_id, key),
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))
);
CREATE INDEX artifacts_project_type ON artifacts (project_id, item_type_id) WHERE deleted_at IS NULL;
CREATE TRIGGER artifacts_no_delete BEFORE DELETE ON artifacts FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

CREATE TABLE artifact_versions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id              uuid NOT NULL REFERENCES artifacts(id) DEFERRABLE INITIALLY DEFERRED,
  version_number           integer NOT NULL CHECK (version_number >= 1),
  item_type_schema_version integer NOT NULL,
  title                    text NOT NULL,
  content                  jsonb NOT NULL,
  content_text             text NOT NULL,
  status                   text NOT NULL,
  priority                 text CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  custom_attributes        jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash             char(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  change_reason            text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid NOT NULL REFERENCES users(id),
  UNIQUE (artifact_id, version_number)
);
CREATE INDEX artifact_versions_fts ON artifact_versions USING gin (to_tsvector('simple', title || ' ' || content_text));
CREATE TRIGGER artifact_versions_append_only BEFORE UPDATE OR DELETE ON artifact_versions FOR EACH ROW EXECUTE FUNCTION rm_append_only();
CREATE TRIGGER artifact_versions_no_truncate BEFORE TRUNCATE ON artifact_versions FOR EACH STATEMENT EXECUTE FUNCTION rm_append_only();

ALTER TABLE artifacts
  ADD CONSTRAINT artifacts_current_version_fk FOREIGN KEY (current_version_id)
  REFERENCES artifact_versions(id) DEFERRABLE INITIALLY DEFERRED;

-- Head pointer integrity: key/type/project never change, the head must be a
-- version of this artifact whose number matches version_number, and the head can
-- only move forward by exactly one version.
CREATE FUNCTION rm_artifacts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  head_artifact uuid;
  head_number integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.key <> OLD.key OR NEW.project_id <> OLD.project_id OR NEW.item_type_id <> OLD.item_type_id
       OR NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at OR NEW.created_by <> OLD.created_by THEN
      RAISE EXCEPTION 'artifact identity (key, project, item type, creation) is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.version_number NOT IN (OLD.version_number, OLD.version_number + 1) THEN
      RAISE EXCEPTION 'artifact version_number must advance by one' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NOT NULL AND NEW.version_number <> OLD.version_number THEN
      RAISE EXCEPTION 'deleted artifacts cannot be edited' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  SELECT artifact_id, version_number INTO head_artifact, head_number FROM artifact_versions WHERE id = NEW.current_version_id;
  IF head_artifact IS NULL THEN
    RETURN NEW; -- version inserted later in the same transaction; checked by the deferred constraint trigger
  END IF;
  IF head_artifact <> NEW.id OR head_number <> NEW.version_number THEN
    RAISE EXCEPTION 'artifact head must point at its own version %', NEW.version_number USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER artifacts_guard BEFORE INSERT OR UPDATE ON artifacts FOR EACH ROW EXECUTE FUNCTION rm_artifacts_guard();

CREATE FUNCTION rm_artifacts_head_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM artifact_versions v WHERE v.id = NEW.current_version_id AND v.artifact_id = NEW.id AND v.version_number = NEW.version_number
  ) THEN
    RAISE EXCEPTION 'artifact % head does not match version %', NEW.key, NEW.version_number USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER artifacts_head_check AFTER INSERT OR UPDATE ON artifacts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rm_artifacts_head_check();

-- ---------------------------------------------------------------- documents

CREATE TABLE documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects(id),
  title           text NOT NULL,
  description     text,
  version_number  integer NOT NULL DEFAULT 1,   -- optimistic lock for tree + metadata
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL REFERENCES users(id),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  deleted_by      uuid REFERENCES users(id)
);
CREATE INDEX documents_project ON documents (project_id) WHERE deleted_at IS NULL;
CREATE TRIGGER documents_no_delete BEFORE DELETE ON documents FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

-- Ordered tree of artifact references. A node can move (parent/rank change) but
-- always points at the same artifact; removal is soft.
CREATE TABLE document_nodes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id     uuid NOT NULL REFERENCES documents(id),
  parent_node_id  uuid REFERENCES document_nodes(id),
  artifact_id     uuid NOT NULL REFERENCES artifacts(id),
  rank            text COLLATE "C" NOT NULL CHECK (rank ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL REFERENCES users(id),
  removed_at      timestamptz,
  removed_by      uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX document_nodes_sibling_rank ON document_nodes (document_id, parent_node_id, rank) NULLS NOT DISTINCT WHERE removed_at IS NULL;
CREATE UNIQUE INDEX document_nodes_artifact_once ON document_nodes (document_id, artifact_id) WHERE removed_at IS NULL;
CREATE INDEX document_nodes_artifact ON document_nodes (artifact_id) WHERE removed_at IS NULL;
CREATE TRIGGER document_nodes_no_delete BEFORE DELETE ON document_nodes FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

CREATE FUNCTION rm_document_nodes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.artifact_id <> OLD.artifact_id OR NEW.document_id <> OLD.document_id THEN
      RAISE EXCEPTION 'a document node always references the same artifact in the same document' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.removed_at IS NOT NULL AND NEW.removed_at IS NULL THEN
      RAISE EXCEPTION 'removed nodes stay removed' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM documents d JOIN artifacts a ON a.project_id = d.project_id
    WHERE d.id = NEW.document_id AND a.id = NEW.artifact_id
  ) THEN
    RAISE EXCEPTION 'document node must reference an artifact of the same project' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.parent_node_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM document_nodes p WHERE p.id = NEW.parent_node_id AND p.document_id = NEW.document_id
  ) THEN
    RAISE EXCEPTION 'parent node must be in the same document' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_nodes_guard BEFORE INSERT OR UPDATE ON document_nodes FOR EACH ROW EXECUTE FUNCTION rm_document_nodes_guard();

-- ---------------------------------------------------------------- audit log

-- Tamper-evident: one SHA-256 hash chain per project (hash = sha256(prev_hash || canonical event)).
CREATE TABLE audit_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id),
  seq          bigint NOT NULL CHECK (seq >= 1),
  occurred_at  timestamptz NOT NULL,
  actor_id     uuid NOT NULL REFERENCES users(id),
  action       text NOT NULL,
  entity_type  text NOT NULL,
  entity_id    text NOT NULL,
  before       jsonb,
  after        jsonb,
  reason       text,
  prev_hash    char(64) NOT NULL,
  hash         char(64) NOT NULL,
  UNIQUE (project_id, seq)
);
CREATE INDEX audit_events_entity ON audit_events (project_id, entity_type, entity_id);
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION rm_append_only();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION rm_append_only();

-- ---------------------------------------------------------------- no TRUNCATE on soft-delete tables

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'projects', 'item_types', 'id_counters', 'artifacts', 'documents', 'document_nodes'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION rm_no_hard_delete()', t || '_no_truncate', t);
  END LOOP;
END $$;
