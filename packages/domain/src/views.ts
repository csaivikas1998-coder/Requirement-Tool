import type { RichTextDoc } from './content';
import type { ItemTypeDefinition } from './item-types';
import type { Permission, Role } from './rbac';
import type { Priority } from './api';
import type { SnapshotDiff } from './diff';
import type { BaselineView } from './links';

/** API response shapes. */

export interface UserView {
  id: string;
  username: string;
  displayName: string | null;
  email: string | null;
}

export interface ProjectView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  createdAt: string;
  versionNumber: number;
  /**
   * When the project was published (its first baseline). Before that an admin can
   * change item IDs; from then on IDs are frozen and deleted IDs are retired.
   */
  publishedAt: string | null;
  myRole: Role | null;
  myPermissions: Permission[];
}

export interface MemberView {
  user: UserView;
  role: Role;
  grantedAt: string;
}

export interface ItemTypeView {
  id: string;
  key: string;
  prefix: string;
  schemaVersion: number;
  definition: ItemTypeDefinition;
  updatedAt: string;
  /**
   * The ID the next new item of this type will get in this project (list endpoint only).
   * Numbering is per project and per prefix, and only moves forward: deleting an item
   * never frees its number and never renumbers other items.
   */
  nextKey?: string;
}

export interface ArtifactVersionView {
  id: string;
  artifactId: string;
  key: string;
  versionNumber: number;
  itemType: string;
  itemTypeSchemaVersion: number;
  title: string;
  content: RichTextDoc;
  contentText: string;
  status: string;
  priority: Priority | null;
  attributes: Record<string, unknown>;
  contentHash: string;
  changeReason: string | null;
  createdAt: string;
  createdBy: UserView;
  /** Phase 4 variants: which variants include this version; null = all. */
  applicability: string | null;
}

export interface ArtifactView extends ArtifactVersionView {
  /** Stable URI path of this artifact. */
  uri: string;
  locked: boolean;
  createdAtFirst: string;
  deletedAt: string | null;
  /** Documents that place this artifact (reuse). */
  documents?: { id: string; title: string }[];
}

export interface DocumentView {
  id: string;
  projectKey: string;
  title: string;
  description: string | null;
  versionNumber: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentRowView {
  nodeId: string;
  parentNodeId: string | null;
  rank: string;
  depth: number;
  /** Outline number such as 1.2.3, computed from the tree on read. */
  outline: string;
  artifact: ArtifactView;
  /** Number of live documents (including this one) that place the artifact. */
  usageCount: number;
  /** Live traceability links of the artifact (outgoing = it is the source). */
  links: { outgoing: number; incoming: number; suspect: number };
}

export interface DocumentTreeView {
  document: DocumentView;
  rows: DocumentRowView[];
}

export interface AuditEventView {
  id: string;
  seq: number;
  occurredAt: string;
  actor: UserView;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  reason: string | null;
  hash: string;
}

export interface AuditVerifyView {
  ok: boolean;
  checked: number;
  firstBrokenSeq: number | null;
  headHash: string | null;
}

export interface Page<T> {
  items: T[];
  total: number;
}

export interface BaselineRowView {
  nodeId: string;
  parentNodeId: string | null;
  depth: number;
  outline: string;
  /** The exact version pinned by the baseline. */
  artifact: ArtifactVersionView;
}

export interface BaselineTreeView {
  baseline: BaselineView;
  rows: BaselineRowView[];
}

export interface DiffSide {
  kind: 'baseline' | 'live';
  id: string | null;
  name: string;
  createdAt: string | null;
}

export interface DocumentDiffView extends SnapshotDiff {
  documentId: string;
  from: DiffSide;
  to: DiffSide;
}
