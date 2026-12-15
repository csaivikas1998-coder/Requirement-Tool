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
  branched_from_artifact_id: ColumnType<string | null, string | null | undefined, string | null>;
  branched_from_version_id: ColumnType<string | null, string | null | undefined, string | null>;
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
  /** Phase 4 variants: which variants include this version ("ACC AND NOT Trailer"); null = all. */
  applicability: ColumnType<string | null, string | null | undefined, never>;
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
  branched_from_document_id: ColumnType<string | null, string | null | undefined, string | null>;
  branched_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  branched_variant_id: ColumnType<string | null, string | null | undefined, string | null>;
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
  variant_id: ColumnType<string | null, string | null | undefined, never>;
  variant_name: ColumnType<string | null, string | null | undefined, never>;
  variant_features: ColumnType<string[] | null, string[] | null | undefined, never>;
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

export interface CommentsTable {
  id: Generated<string>;
  project_id: string;
  entity_type: string;
  entity_id: string;
  parent_comment_id: string | null;
  body: string;
  resolved_at: Date | null;
  resolved_by: string | null;
  created_at: Timestamp;
  created_by: string;
  deleted_at: Date | null;
  deleted_by: string | null;
}

export interface ReauthChallengesTable {
  id: Generated<string>;
  user_id: string;
  token_hash: string;
  created_at: Timestamp;
  expires_at: Timestamp;
  used_at: Date | null;
}

export interface SignaturesTable {
  id: Generated<string>;
  project_id: string;
  user_id: string;
  meaning: string;
  entity_type: string;
  entity_id: string;
  entity_hash: string;
  signed_at: Timestamp;
  reauth_method: string;
  comment: string | null;
  created_at: Timestamp;
}

export interface ReviewPackagesTable {
  id: Generated<string>;
  project_id: string;
  name: string;
  description: string | null;
  document_ids: Json<string[]>;
  baseline_set_id: string | null;
  status: Generated<string>;
  due_at: Date | null;
  created_at: Timestamp;
  created_by: string;
  closed_at: Date | null;
  closed_by: string | null;
}

export interface ReviewPackageReviewersTable {
  review_package_id: string;
  user_id: string;
  status: Generated<string>;
  comment: string | null;
  signature_id: string | null;
  responded_at: Date | null;
}

export interface BaselineSetsTable {
  id: Generated<string>;
  project_id: string;
  name: string;
  description: string | null;
  version_number: Generated<number>;
  created_at: Timestamp;
  created_by: string;
}

export interface BaselineSetMembersTable {
  baseline_set_id: string;
  baseline_id: string;
  document_id: string;
}

export interface EvidenceLinksTable {
  id: Generated<string>;
  project_id: string;
  entity_type: string;
  entity_id: string;
  url: string;
  label: string | null;
  doc_type: string | null;
  created_at: Timestamp;
  created_by: string;
  deleted_at: Date | null;
  deleted_by: string | null;
}

export interface ProjectEvidenceConnectorsTable {
  project_id: string;
  provider: string;
  folder_url: string;
  display_name: string | null;
  updated_at: Timestamp;
  updated_by: string;
}

export interface SavedViewsTable {
  id: Generated<string>;
  project_id: string;
  document_id: string | null;
  name: string;
  owner_id: string;
  visibility: string;
  query: string;
  columns: Json<string[]> | null;
  version_number: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TestRunsTable {
  id: Generated<string>;
  project_id: string;
  number: number;
  name: string;
  description: string | null;
  status: Generated<string>;
  source: Generated<string>;
  ci: Json<Record<string, unknown>> | null;
  baseline_id: string | null;
  created_at: Timestamp;
  created_by: string;
  closed_at: Date | null;
  closed_by: string | null;
  variant_id: ColumnType<string | null, string | null | undefined, never>;
}

export interface TestRunCasesTable {
  run_id: string;
  artifact_id: string;
  added_at: Timestamp;
  added_by: string;
}

export interface TestResultsTable {
  id: Generated<string>;
  project_id: string;
  run_id: string;
  artifact_id: string;
  artifact_version_id: string;
  result: string;
  notes: string | null;
  duration_ms: number | null;
  external_ref: string | null;
  recorded_at: Timestamp;
  recorded_by: string;
}

export interface ApiTokensTable {
  id: Generated<string>;
  project_id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  token_hash: string;
  role: string;
  expires_at: Date | null;
  last_used_at: Date | null;
  created_at: Timestamp;
  created_by: string;
  revoked_at: Date | null;
  revoked_by: string | null;
}

export interface WebhooksTable {
  id: Generated<string>;
  project_id: string;
  url: string;
  secret: string;
  events: string[];
  active: Generated<boolean>;
  last_seq: ColumnType<number, number | undefined, number>;
  version_number: Generated<number>;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
  deleted_at: Date | null;
  deleted_by: string | null;
}

export interface WebhookDeliveriesTable {
  id: Generated<string>;
  webhook_id: string;
  audit_seq: number;
  event: string;
  ok: boolean;
  status_code: number | null;
  error: string | null;
  attempts: number;
  delivered_at: Timestamp;
}

export interface GitIntegrationsTable {
  project_id: string;
  secret: string;
  repo_url: string | null;
  updated_at: Timestamp;
  updated_by: string;
}

export interface ExternalRefsTable {
  id: Generated<string>;
  project_id: string;
  artifact_id: string;
  kind: string;
  url: string;
  ref: string | null;
  title: string | null;
  source: string;
  created_at: Timestamp;
  created_by: string;
  deleted_at: Date | null;
  deleted_by: string | null;
}

export interface ReqifIdentifiersTable {
  project_id: string;
  artifact_id: string;
  identifier: string;
  created_at: Timestamp;
}

export interface ArtifactExtensionsTable {
  artifact_id: string;
  project_id: string;
  data: Json<Record<string, unknown>>;
  updated_at: Timestamp;
}

export interface ReqifAttachmentsTable {
  project_id: string;
  sha256: string;
  path: string;
  mime_type: string | null;
  bytes: Buffer;
  created_at: Timestamp;
}

export interface ReqifDocumentIdentifiersTable {
  project_id: string;
  document_id: string;
  identifier: string;
}

export interface ReqifLinkIdentifiersTable {
  project_id: string;
  link_id: string;
  identifier: string;
}

export interface FeaturesTable {
  id: Generated<string>;
  project_id: string;
  key: string;
  name: string;
  description: string | null;
  parent_id: string | null;
  kind: string;
  retired: Generated<boolean>;
  version_number: Generated<number>;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
}

export interface VariantsTable {
  id: Generated<string>;
  project_id: string;
  name: string;
  description: string | null;
  features: string[];
  version_number: Generated<number>;
  created_at: Timestamp;
  created_by: string;
  updated_at: Timestamp;
  deleted_at: Date | null;
  deleted_by: string | null;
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
  comments: CommentsTable;
  reauth_challenges: ReauthChallengesTable;
  signatures: SignaturesTable;
  review_packages: ReviewPackagesTable;
  review_package_reviewers: ReviewPackageReviewersTable;
  baseline_sets: BaselineSetsTable;
  baseline_set_members: BaselineSetMembersTable;
  evidence_links: EvidenceLinksTable;
  project_evidence_connectors: ProjectEvidenceConnectorsTable;
  saved_views: SavedViewsTable;
  test_runs: TestRunsTable;
  test_run_cases: TestRunCasesTable;
  test_results: TestResultsTable;
  api_tokens: ApiTokensTable;
  webhooks: WebhooksTable;
  webhook_deliveries: WebhookDeliveriesTable;
  git_integrations: GitIntegrationsTable;
  external_refs: ExternalRefsTable;
  reqif_identifiers: ReqifIdentifiersTable;
  reqif_document_identifiers: ReqifDocumentIdentifiersTable;
  reqif_link_identifiers: ReqifLinkIdentifiersTable;
  artifact_extensions: ArtifactExtensionsTable;
  reqif_attachments: ReqifAttachmentsTable;
  features: FeaturesTable;
  variants: VariantsTable;
}

export type UserRow = Selectable<UsersTable>;
export type ArtifactRow = Selectable<ArtifactsTable>;
export type ArtifactVersionRow = Selectable<ArtifactVersionsTable>;
export type NewArtifactVersion = Insertable<ArtifactVersionsTable>;
