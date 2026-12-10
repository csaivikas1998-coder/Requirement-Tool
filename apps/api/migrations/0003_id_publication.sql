-- Item IDs: editable by an admin until the project is published, frozen afterwards.
--
-- * A project is "published" when its first baseline is created. projects.published_at
--   is set once, by the database, and never cleared.
-- * Before publication an admin may renumber an item (same prefix). Deleting an
--   item frees its number: deleted items do not hold numbers yet.
-- * From publication on, keys never change, counters only move forward, and the key
--   of every deleted item is retired: no other item can ever take it.

ALTER TABLE projects ADD COLUMN published_at timestamptz;

CREATE FUNCTION rm_projects_publish_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.published_at IS NOT NULL AND NEW.published_at IS DISTINCT FROM OLD.published_at THEN
    RAISE EXCEPTION 'a project stays published' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER projects_publish_once BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION rm_projects_publish_once();

-- Keys only need to be unique among live items. Deleted items keep their key for
-- history; after publication the guard below stops any other item from taking it.
ALTER TABLE artifacts DROP CONSTRAINT artifacts_project_id_key_key;
CREATE UNIQUE INDEX artifacts_live_key ON artifacts (project_id, key) WHERE deleted_at IS NULL;
CREATE INDEX artifacts_project_key ON artifacts (project_id, key);

CREATE FUNCTION rm_project_published(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT published_at IS NOT NULL FROM projects WHERE id = p
$$;

CREATE OR REPLACE FUNCTION rm_artifacts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  head_artifact uuid;
  head_number integer;
  type_prefix text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.project_id <> OLD.project_id OR NEW.item_type_id <> OLD.item_type_id
       OR NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at OR NEW.created_by <> OLD.created_by THEN
      RAISE EXCEPTION 'artifact identity (project, item type, creation) is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.key <> OLD.key THEN
      IF rm_project_published(NEW.project_id) THEN
        RAISE EXCEPTION 'IDs are frozen once the project is published (first baseline)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF OLD.deleted_at IS NOT NULL OR NEW.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'deleted artifacts cannot be renumbered' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    IF NEW.version_number NOT IN (OLD.version_number, OLD.version_number + 1) THEN
      RAISE EXCEPTION 'artifact version_number must advance by one' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NOT NULL AND NEW.version_number <> OLD.version_number THEN
      RAISE EXCEPTION 'deleted artifacts cannot be edited' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.key <> OLD.key THEN
    SELECT prefix INTO type_prefix FROM item_types WHERE id = NEW.item_type_id;
    IF split_part(NEW.key, '-', 1) <> type_prefix THEN
      RAISE EXCEPTION 'artifact key % must use its item type prefix %', NEW.key, type_prefix USING ERRCODE = 'check_violation';
    END IF;
    -- Retired keys: once published, a key that any item ever had is never given out again.
    IF rm_project_published(NEW.project_id)
       AND EXISTS (SELECT 1 FROM artifacts WHERE project_id = NEW.project_id AND key = NEW.key AND id <> NEW.id) THEN
      RAISE EXCEPTION 'ID % was already used in this project and is retired', NEW.key USING ERRCODE = 'unique_violation';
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

-- Counters may move back only before publication (renumbering, freeing the top number).
CREATE OR REPLACE FUNCTION rm_id_counters_forward() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.prefix <> OLD.prefix OR NEW.project_id <> OLD.project_id THEN
    RAISE EXCEPTION 'id counter identity is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.last_value < OLD.last_value AND rm_project_published(NEW.project_id) THEN
    RAISE EXCEPTION 'id counters only move forward once the project is published' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- The first baseline publishes the project. From then on numbering continues after
-- the highest number ever used, deleted items included.
CREATE FUNCTION rm_baselines_publish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT rm_project_published(NEW.project_id) THEN
    UPDATE projects SET published_at = now() WHERE id = NEW.project_id;
    INSERT INTO id_counters (project_id, prefix, last_value)
      SELECT a.project_id, split_part(a.key, '-', 1), max(split_part(a.key, '-', 2)::bigint)
        FROM artifacts a WHERE a.project_id = NEW.project_id
       GROUP BY a.project_id, split_part(a.key, '-', 1)
    ON CONFLICT (project_id, prefix) DO UPDATE SET last_value = GREATEST(id_counters.last_value, EXCLUDED.last_value);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER baselines_publish AFTER INSERT ON baselines FOR EACH ROW EXECUTE FUNCTION rm_baselines_publish();

-- Projects that already have a baseline are published as of their first one.
UPDATE projects p SET published_at = b.first
  FROM (SELECT project_id, min(created_at) AS first FROM baselines GROUP BY project_id) b
 WHERE b.project_id = p.id AND p.published_at IS NULL;

-- Unpublished projects: counters follow the highest live number, so a number freed by
-- an earlier delete of the newest item is given out again.
UPDATE id_counters c SET last_value = COALESCE((
    SELECT max(split_part(a.key, '-', 2)::bigint) FROM artifacts a
     WHERE a.project_id = c.project_id AND a.deleted_at IS NULL AND split_part(a.key, '-', 1) = c.prefix), 0)
  FROM projects p
 WHERE p.id = c.project_id AND p.published_at IS NULL;
