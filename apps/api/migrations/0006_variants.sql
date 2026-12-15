-- Phase 4: Variant Management (feature models) and branching/reuse.
--   * A project has a feature model: a tree of features, each mandatory, optional,
--     one of an alternative (XOR) group, or one of an OR group under its parent.
--   * A variant is a named, valid selection of features.
--   * Every artifact version may carry an applicability rule ("ACC AND NOT Trailer").
--     A document viewed, exported or baselined for a variant shows only the items
--     whose rule holds (and whose parents are shown). One master spec ("150%"),
--     many variant specs.
--   * Branching copies a document into new items that remember the exact origin
--     version they came from, so changes on either side can be compared and pulled.

CREATE TABLE features (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects(id),
  key            text NOT NULL CHECK (key ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$'),
  name           text NOT NULL,
  description    text,
  parent_id      uuid REFERENCES features(id),
  kind           text NOT NULL DEFAULT 'optional' CHECK (kind IN ('mandatory', 'optional', 'alternative', 'or')),
  retired        boolean NOT NULL DEFAULT false,
  version_number integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid NOT NULL REFERENCES users(id),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, key),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE TRIGGER features_no_delete BEFORE DELETE ON features FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

-- A feature's key is what applicability rules refer to: it never changes.
CREATE FUNCTION rm_features_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key <> OLD.key OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'a feature''s key cannot be changed (rules refer to it)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER features_guard BEFORE UPDATE ON features FOR EACH ROW EXECUTE FUNCTION rm_features_guard();

CREATE TABLE variants (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid NOT NULL REFERENCES projects(id),
  name           text NOT NULL,
  description    text,
  features       text[] NOT NULL DEFAULT '{}',
  version_number integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid NOT NULL REFERENCES users(id),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  deleted_by     uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX variants_name ON variants (project_id, lower(name)) WHERE deleted_at IS NULL;
CREATE TRIGGER variants_no_delete BEFORE DELETE ON variants FOR EACH ROW EXECUTE FUNCTION rm_no_hard_delete();

-- Applicability is versioned with the item (a new version when it changes) but is
-- not part of the content hash: it decides where an item is used, not what it says.
ALTER TABLE artifact_versions ADD COLUMN applicability text;

-- A baseline of one variant: only the items that variant includes, plus the
-- feature selection it was taken with (frozen, since the variant may change later).
ALTER TABLE baselines ADD COLUMN variant_id uuid REFERENCES variants(id);
ALTER TABLE baselines ADD COLUMN variant_name text;
ALTER TABLE baselines ADD COLUMN variant_features text[];

ALTER TABLE test_runs ADD COLUMN variant_id uuid REFERENCES variants(id);

-- Branching provenance: the item (and exact version) a branched copy came from.
-- branched_from_version_id moves forward when changes are pulled from the origin.
ALTER TABLE artifacts ADD COLUMN branched_from_artifact_id uuid REFERENCES artifacts(id);
ALTER TABLE artifacts ADD COLUMN branched_from_version_id uuid REFERENCES artifact_versions(id);
ALTER TABLE documents ADD COLUMN branched_from_document_id uuid REFERENCES documents(id);
ALTER TABLE documents ADD COLUMN branched_at timestamptz;
ALTER TABLE documents ADD COLUMN branched_variant_id uuid REFERENCES variants(id);
CREATE INDEX artifacts_branched_from ON artifacts (branched_from_artifact_id) WHERE branched_from_artifact_id IS NOT NULL;
