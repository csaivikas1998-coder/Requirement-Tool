-- Phase 3: configurable workflow state machines, comment threads & review
-- packages, Electronic Signatures, Baseline Sets, saved Views, and evidence
-- links. Workflow transitions and entry-rule guards live in item_types.definition
-- (JSONB), already covered by migration 0001; nothing to add there.

-- ---------------------------------------------------------------- comments
CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  entity_type text NOT NULL CHECK (entity_type IN ('artifact', 'document', 'baseline', 'review_package')),
  entity_id uuid NOT NULL,
  parent_comment_id uuid REFERENCES comments(id),
  body text NOT NULL,
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES users(id),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES users(id)
);
CREATE INDEX comments_entity ON comments (entity_type, entity_id, created_at);

-- Comment bodies are never edited: only resolve/reopen and soft-delete are allowed.
CREATE FUNCTION rm_comments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.body <> OLD.body OR NEW.entity_type <> OLD.entity_type OR NEW.entity_id <> OLD.entity_id
     OR NEW.created_at <> OLD.created_at OR NEW.created_by <> OLD.created_by OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'a comment''s body and identity cannot be changed (resolve, reopen or delete it instead)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER comments_guard BEFORE UPDATE ON comments FOR EACH ROW EXECUTE FUNCTION rm_comments_guard();

-- ---------------------------------------------------------- re-auth challenges
-- Short-lived, single-use tokens: the "re-authentication / signed token
-- challenge" a caller must present immediately before signing something.
CREATE TABLE reauth_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash char(64) NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX reauth_challenges_user ON reauth_challenges (user_id, expires_at);

-- ---------------------------------------------------------------- signatures
-- Electronic Signatures (Section 4.3): signer identity, UTC timestamp, meaning,
-- and a cryptographic binding (entity_hash) to the exact artifact_version_id or
-- baseline_id/baseline_set_id/review_package_id signed. Append-only.
CREATE TABLE signatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  user_id uuid NOT NULL REFERENCES users(id),
  meaning text NOT NULL CHECK (meaning IN ('Reviewed', 'Approved', 'Verified')),
  entity_type text NOT NULL CHECK (entity_type IN ('artifact_version', 'baseline', 'baseline_set', 'review_package')),
  entity_id uuid NOT NULL,
  entity_hash text NOT NULL,
  signed_at timestamptz NOT NULL,
  reauth_method text NOT NULL,
  comment text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX signatures_entity ON signatures (entity_type, entity_id);

CREATE FUNCTION rm_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records are append-only and cannot be changed or removed', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER signatures_immutable BEFORE UPDATE OR DELETE ON signatures FOR EACH ROW EXECUTE FUNCTION rm_immutable();

-- --------------------------------------------------------- review packages
CREATE TABLE review_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  name text NOT NULL,
  description text,
  document_ids jsonb NOT NULL DEFAULT '[]',
  baseline_set_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES users(id),
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id)
);

CREATE TABLE review_package_reviewers (
  review_package_id uuid NOT NULL REFERENCES review_packages(id),
  user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'changes_requested')),
  comment text,
  signature_id uuid REFERENCES signatures(id),
  responded_at timestamptz,
  PRIMARY KEY (review_package_id, user_id)
);

-- ----------------------------------------------------------- baseline sets
-- Section 3.6: groups one baseline per document into a frozen configuration.
CREATE TABLE baseline_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  name text NOT NULL,
  description text,
  version_number integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES users(id)
);

CREATE TABLE baseline_set_members (
  baseline_set_id uuid NOT NULL REFERENCES baseline_sets(id),
  baseline_id uuid NOT NULL REFERENCES baselines(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  PRIMARY KEY (baseline_set_id, baseline_id)
);
-- At most one baseline per document in a given set.
CREATE UNIQUE INDEX baseline_set_members_one_per_doc ON baseline_set_members (baseline_set_id, document_id);

ALTER TABLE review_packages ADD CONSTRAINT review_packages_baseline_set_fk FOREIGN KEY (baseline_set_id) REFERENCES baseline_sets(id);

-- Membership is fixed at creation: no row may ever be changed or removed. There is
-- deliberately no "add member" API, so the only INSERTs happen in the same
-- transaction as the owning baseline_sets row.
CREATE TRIGGER baseline_set_members_immutable BEFORE UPDATE OR DELETE ON baseline_set_members FOR EACH ROW EXECUTE FUNCTION rm_immutable();

-- ----------------------------------------------------------------- evidence
-- Links (never files) to external supporting evidence, e.g. in a Google Drive
-- or SharePoint folder configured per project.
CREATE TABLE evidence_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  entity_type text NOT NULL CHECK (entity_type IN ('artifact', 'baseline', 'baseline_set')),
  entity_id uuid NOT NULL,
  url text NOT NULL,
  label text,
  doc_type text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES users(id),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES users(id)
);
CREATE INDEX evidence_links_entity ON evidence_links (entity_type, entity_id);

CREATE TABLE project_evidence_connectors (
  project_id uuid PRIMARY KEY REFERENCES projects(id),
  provider text NOT NULL CHECK (provider IN ('google_drive', 'sharepoint')),
  folder_url text NOT NULL,
  display_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES users(id)
);

-- ------------------------------------------------------------------- views
-- Saved Views: a name + an advanced query (packages/domain query-language.ts)
-- over artifact fields and attributes, optionally scoped to one document (Grid
-- View) or project-wide, private to the owner or shared with the project.
CREATE TABLE saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  document_id uuid REFERENCES documents(id),
  name text NOT NULL,
  owner_id uuid NOT NULL REFERENCES users(id),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'project')),
  query text NOT NULL,
  columns jsonb,
  version_number integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX saved_views_project ON saved_views (project_id, visibility);
CREATE INDEX saved_views_owner ON saved_views (owner_id);
