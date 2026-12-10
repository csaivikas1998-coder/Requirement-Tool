import type {
  ArtifactVersionView,
  ArtifactView,
  AuditEventView,
  AuditVerifyView,
  DocumentTreeView,
  DocumentView,
  ItemTypeView,
  MemberView,
  Page,
  Placement,
  ProjectView,
  Role,
  UpdateArtifactInput,
  BatchUpdateArtifactsInput,
  CreateArtifactInput,
  UserView,
  ArtifactLinksView,
  BaselineTreeView,
  BaselineVerifyView,
  BaselineView,
  CoverageView,
  DocumentDiffView,
  ImpactDirection,
  ImpactView,
  ItemTypeDefinition,
  LinkTypeView,
  LinkView,
  MatrixView,
} from '@rm/domain';
import { getToken } from './auth';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
  /** Someone else changed the item since it was loaded. */
  get isVersionConflict(): boolean {
    return this.status === 412;
  }
}

async function call<T>(method: string, path: string, body?: unknown, ifMatch?: number): Promise<T> {
  const headers: Record<string, string> = {};
  const token = await getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (ifMatch !== undefined) headers['If-Match'] = `"${ifMatch}"`;
  const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) {
    const e = data?.error ?? {};
    const details = Array.isArray(e.details) ? `: ${e.details.map((d: unknown) => (typeof d === 'string' ? d : (d as { message?: string }).message)).join('; ')}` : '';
    throw new ApiError(r.status, e.code ?? 'error', `${e.message ?? r.statusText}${details}`, e.details);
  }
  return data as T;
}

const p = (key: string) => `/api/v1/projects/${encodeURIComponent(key)}`;

export const api = {
  me: () => call<UserView>('GET', '/api/v1/me'),

  projects: () => call<ProjectView[]>('GET', '/api/v1/projects'),
  project: (key: string) => call<ProjectView>('GET', p(key)),
  createProject: (input: { key: string; name: string; description?: string }) => call<ProjectView>('POST', '/api/v1/projects', input),

  members: (key: string) => call<MemberView[]>('GET', `${p(key)}/members`),
  setMember: (key: string, username: string, role: Role) => call<MemberView[]>('PUT', `${p(key)}/members/${encodeURIComponent(username)}`, { role }),
  removeMember: (key: string, username: string) => call<MemberView[]>('DELETE', `${p(key)}/members/${encodeURIComponent(username)}`, {}),

  itemTypes: (key: string) => call<ItemTypeView[]>('GET', `${p(key)}/item-types`),

  artifacts: (key: string, q: { itemType?: string; q?: string; includeDeleted?: boolean; limit?: number } = {}) => {
    const s = new URLSearchParams();
    if (q.limit) s.set('limit', String(q.limit));
    if (q.itemType) s.set('itemType', q.itemType);
    if (q.q) s.set('q', q.q);
    if (q.includeDeleted) s.set('includeDeleted', 'true');
    return call<Page<ArtifactView>>('GET', `${p(key)}/artifacts?${s}`);
  },
  artifact: (key: string, artifactKey: string) => call<ArtifactView>('GET', `${p(key)}/artifacts/${artifactKey}`),
  createArtifact: (key: string, input: CreateArtifactInput) => call<ArtifactView>('POST', `${p(key)}/artifacts`, input),
  updateArtifact: (key: string, artifactKey: string, version: number, input: UpdateArtifactInput) =>
    call<ArtifactView>('PATCH', `${p(key)}/artifacts/${artifactKey}`, input, version),
  /** Several edits in one go (grid fill and paste): all succeed or nothing changes. */
  batchUpdate: (key: string, input: BatchUpdateArtifactsInput) => call<{ updated: string[]; unchanged: string[] }>('POST', `${p(key)}/artifacts/batch-update`, input),
  renumberArtifact: (key: string, artifactKey: string, newKey: string, reason: string) =>
    call<ArtifactView>('POST', `${p(key)}/artifacts/${artifactKey}/renumber`, { newKey, reason }),
  retiredKeys: (key: string) => call<{ keys: string[] }>('GET', `${p(key)}/artifacts/retired`),
  deleteArtifact: (key: string, artifactKey: string, reason: string) => call<ArtifactView>('DELETE', `${p(key)}/artifacts/${artifactKey}`, { reason }),
  versions: (key: string, artifactKey: string) => call<ArtifactVersionView[]>('GET', `${p(key)}/artifacts/${artifactKey}/versions`),

  documents: (key: string) => call<DocumentView[]>('GET', `${p(key)}/documents`),
  createDocument: (key: string, input: { title: string; description?: string }) => call<DocumentView>('POST', `${p(key)}/documents`, input),
  tree: (key: string, docId: string) => call<DocumentTreeView>('GET', `${p(key)}/documents/${docId}/tree`),
  addNode: (key: string, docId: string, version: number, placement: Placement, create?: CreateArtifactInput, artifactKey?: string) =>
    call<{ nodeId: string; artifactKey: string; documentVersion: number }>('POST', `${p(key)}/documents/${docId}/nodes`, { placement, create, artifactKey }, version),
  moveNode: (key: string, docId: string, nodeId: string, version: number, placement: Placement) =>
    call<{ documentVersion: number }>('POST', `${p(key)}/documents/${docId}/nodes/${nodeId}/move`, { placement }, version),
  removeNode: (key: string, docId: string, nodeId: string, version: number, reason: string, deleteArtifacts: boolean) =>
    call<{ documentVersion: number }>('DELETE', `${p(key)}/documents/${docId}/nodes/${nodeId}`, { reason, deleteArtifacts }, version),

  audit: (key: string, q: { entityType?: string; entityId?: string } = {}) => {
    const s = new URLSearchParams({ limit: '200' });
    if (q.entityType) s.set('entityType', q.entityType);
    if (q.entityId) s.set('entityId', q.entityId);
    return call<Page<AuditEventView>>('GET', `${p(key)}/audit?${s}`);
  },
  verifyAudit: (key: string) => call<AuditVerifyView>('GET', `${p(key)}/audit/verify`),

  updateItemType: (key: string, typeKey: string, schemaVersion: number, definition: ItemTypeDefinition, reason?: string) =>
    call<ItemTypeView>('PATCH', `${p(key)}/item-types/${typeKey}`, { definition, reason }, schemaVersion),

  // Traceability (Phase 2)
  linkTypes: (key: string) => call<LinkTypeView[]>('GET', `${p(key)}/link-types`),
  links: (key: string, q: { artifact?: string; type?: string; suspect?: boolean } = {}) => {
    const s = new URLSearchParams();
    if (q.artifact) s.set('artifact', q.artifact);
    if (q.type) s.set('type', q.type);
    if (q.suspect !== undefined) s.set('suspect', String(q.suspect));
    return call<LinkView[]>('GET', `${p(key)}/links?${s}`);
  },
  artifactLinks: (key: string, artifactKey: string) => call<ArtifactLinksView>('GET', `${p(key)}/artifacts/${artifactKey}/links`),
  createLink: (key: string, input: { linkType: string; sourceKey: string; targetKey: string }) => call<LinkView>('POST', `${p(key)}/links`, input),
  deleteLink: (key: string, id: string, version: number, reason: string) => call<LinkView>('DELETE', `${p(key)}/links/${id}`, { reason }, version),
  clearSuspect: (key: string, id: string, version: number, rationale: string) => call<LinkView>('POST', `${p(key)}/links/${id}/clear-suspect`, { rationale }, version),
  impact: (key: string, artifactKey: string, direction: ImpactDirection, depth: number) =>
    call<ImpactView>('GET', `${p(key)}/artifacts/${artifactKey}/impact?direction=${direction}&depth=${depth}`),
  coverage: (key: string, chain: string[]) => call<CoverageView>('GET', `${p(key)}/traceability/coverage?chain=${encodeURIComponent(chain.join(','))}`),
  matrix: (key: string, rows: string, cols: string) => call<MatrixView>('GET', `${p(key)}/traceability/matrix?rows=${rows}&cols=${cols}`),

  // Baselines (Phase 2)
  baselines: (key: string, docId: string) => call<BaselineView[]>('GET', `${p(key)}/documents/${docId}/baselines`),
  createBaseline: (key: string, docId: string, input: { name: string; description?: string }) => call<BaselineView>('POST', `${p(key)}/documents/${docId}/baselines`, input),
  baselineTree: (key: string, id: string) => call<BaselineTreeView>('GET', `${p(key)}/baselines/${id}/tree`),
  verifyBaseline: (key: string, id: string) => call<BaselineVerifyView>('GET', `${p(key)}/baselines/${id}/verify`),
  diff: (key: string, docId: string, from: string, to: string) => call<DocumentDiffView>('GET', `${p(key)}/documents/${docId}/diff?from=${from}&to=${to}`),
};
