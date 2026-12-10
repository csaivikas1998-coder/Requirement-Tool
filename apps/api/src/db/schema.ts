import type { ColumnType, Generated, Insertable, Selectable } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type Json<T = unknown> = ColumnType<T, string, string>;

export interface UsersTable {
  id: Generated<string>;
  subject: string;
  username: string;
  display_name: string | null;
  email: string | null;
  created_at: Timestamp;
  last_seen_at: Timestamp;
}

export interface ProjectsTable {
  id: Generated<string>;
  key: string;
  name: string;
  description: string | null;
  version_number: Generated<number>;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
  deleted_at: Date | null;
  deleted_by: string | null;
  /** Set by the database when the first baseline is created. IDs are frozen from then on. */
  published_at: Date | null;
}

export interface ProjectMembersTable {
  project_id: string;
  user_id: string;
  role: string;
  granted_at: Timestamp;
  granted_by: string;
}

export interface ItemTypesTable {
  id: Generated<string>;
  project_id: string;
  key: string;
  prefix: string;
  schema_version: Generated<number>;
  definition: Json;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
}

export interface ItemTypeVersionsTable {
  item_type_id: string;
  schema_version: number;
  definition: Json;
  created_at: Timestamp;
  created_by: string;
}

export interface IdCountersTable {
  project_id: string;
  prefix: string;
  last_value: ColumnType<string, number | undefined, number>;
}

export interface ArtifactsTable {
  id: string;
  project_id: string;
  key: string;
  item_type_id: string;
  current_version_id: string;
  version_number: number;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
  updated_by: string;
  deleted_at: Date | null;
  deleted_by: string | null;
}

export interface ArtifactVersionsTable {
  id: string;
  artifact_id: string;
  version_number: number;
  item_type_schema_version: number;
  title: string;
  content: Json;
  content_text: string;
  status: string;
  priority: string | null;
  custom_attributes: Json<Record<string, unknown>>;
  content_hash: string;
  change_reason: string | null;
  created_at: Timestamp;
  created_by: string;
}

export interface DocumentsTable {
  id: Generated<string>;
  project_id: string;
  title: string;
  description: string | null;
  version_number: Generated<number>;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
  deleted_at: Date | null;
  deleted_by: string | null;
}

export interface DocumentNodesTable {
  id: Generated<string>;
  document_id: string;
  parent_node_id: string | null;
  artifact_id: string;
  rank: string;
  created_at: Timestamp;
  created_by: string;
  removed_at: Date | null;
  removed_by: string | null;
}

export interface AuditEventsTable {
  id: Generated<string>;
  project_id: string;
  seq: ColumnType<string, number, never>;
  occurred_at: Timestamp;
  actor_id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before: Json | null;
  after: Json | null;
  reason: string | null;
  prev_hash: string;
  hash: string;
}

export interface LinkTypesTable {
  id: Generated<string>;
  project_id: string;
  key: string;
  name: string;
  reverse_name: string;
  description: string | null;
  suspect_on_source_change: boolean;
  suspect_on_target_change: boolean;
  retired: Generated<boolean>;
  version_number: Generated<number>;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
}

export interface LinksTable {
  id: Generated<string>;
  project_id: string;
  link_type_id: string;
  source_id: string;
  target_id: string;
  source_version_id: string;
  source_content_hash: string;
  target_version_id: string;
  target_content_hash: string;
  is_suspect: Generated<boolean>;
  suspect_since: Date | null;
  version_number: Generated<number>;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
  updated_by: string;
  deleted_at: Date | null;
  deleted_by: string | null;
}

export interface BaselinesTable {
  id: Generated<string>;
  project_id: string;
  document_id: string;
  name: string;
  description: string | null;
  document_title: string;
  document_version_number: number;
  node_count: number;
  link_count: number;
  snapshot_hash: string;
  created_at: Timestamp;
  created_by: string;
}

export interface BaselineNodesTable {
  baseline_id: string;
  node_id: string;
  parent_node_id: string | null;
  artifact_id: string;
  artifact_version_id: string;
  rank: string;
  position: number;
  depth: number;
  outline: string;
}

export interface BaselineLinksTable {
  baseline_id: string;
  link_id: string;
  link_type_id: string;
  source_id: string;
  target_id: string;
  source_version_id: string;
  target_version_id: string;
  is_suspect: boolean;
}

export interface DB {
  users: UsersTable;
  projects: ProjectsTable;
  project_members: ProjectMembersTable;
  item_types: ItemTypesTable;
  item_type_versions: ItemTypeVersionsTable;
  id_counters: IdCountersTable;
  artifacts: ArtifactsTable;
  artifact_versions: ArtifactVersionsTable;
  documents: DocumentsTable;
  document_nodes: DocumentNodesTable;
  audit_events: AuditEventsTable;
  link_types: LinkTypesTable;
  links: LinksTable;
  baselines: BaselinesTable;
  baseline_nodes: BaselineNodesTable;
  baseline_links: BaselineLinksTable;
}

export type UserRow = Selectable<UsersTable>;
export type ArtifactRow = Selectable<ArtifactsTable>;
export type ArtifactVersionRow = Selectable<ArtifactVersionsTable>;
export type NewArtifactVersion = Insertable<ArtifactVersionsTable>;
