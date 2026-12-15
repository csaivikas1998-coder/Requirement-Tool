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
  CommentEntityType,
  CommentView,
  CreateCommentInput,
  SignableEntityType,
  SignatureView,
  SignatureRequestInput,
  CreateReviewPackageInput,
  ReviewPackageView,
  RespondReviewInput,
  CreateBaselineSetInput,
  UpdateBaselineSetInput,
  BaselineSetView,
  EvidenceEntityType,
  EvidenceLinkView,
  CreateEvidenceLinkInput,
  ProjectEvidenceConnectorView,
  SetEvidenceConnectorInput,
  SavedViewView,
  CreateSavedViewInput,
  UpdateSavedViewInput,
  TestRunView,
  TestRunDetailView,
  CreateTestRunInput,
  RecordResultsInput,
  ArtifactVerificationView,
  JUnitImportView,
  ApiTokenView,
  CreatedApiTokenView,
  CreateApiTokenInput,
  WebhookView,
  CreatedWebhookView,
  CreateWebhookInput,
  UpdateWebhookInput,
  WebhookDeliveryView,
  GitIntegrationView,
  SetGitIntegrationInput,
  ExternalRefView,
  CreateExternalRefInput,
  FeatureView,
  CreateFeatureInput,
  UpdateFeatureInput,
  VariantView,
  CreateVariantInput,
  UpdateVariantInput,
  BranchDocumentInput,
  BranchStatusView,
  InterchangeFormat,
  ImportReportView,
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

/** Send a file as the request body; answers JSON. A 422 import report is returned, not thrown. */
async function upload<T>(path: string, file: Blob, fileName?: string, acceptStatus: number[] = []): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
  const token = await getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (fileName) headers['X-File-Name'] = encodeURIComponent(fileName);
  const r = await fetch(path, { method: 'POST', headers, body: file });
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok && !acceptStatus.includes(r.status)) {
    const e = data?.error ?? {};
    throw new ApiError(r.status, e.code ?? 'error', e.message ?? r.statusText, e.details);
  }
  return data as T;
}

/** Fetch a file and hand it to the browser as a download. */
async function download(path: string, init: RequestInit = {}): Promise<void> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  const token = await getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(path, { ...init, headers });
  if (!r.ok) {
    const data = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
    throw new ApiError(r.status, data?.error?.code ?? 'error', data?.error?.message ?? r.statusText);
  }
  const cd = r.headers.get('content-disposition') ?? '';
  const name = /filename\*=UTF-8''([^;]+)/.exec(cd)?.[1] ?? /filename="([^"]+)"/.exec(cd)?.[1] ?? 'export';
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = decodeURIComponent(name);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  signBaseline: (key: string, id: string, input: SignatureRequestInput) => call<{ ok: true }>('POST', `${p(key)}/baselines/${id}/sign`, input),

  // Phase 3: re-authentication + Electronic Signatures
  reauth: () => call<{ token: string; expiresAt: string }>('POST', '/api/v1/auth/reauth'),
  signatures: (key: string, entityType: SignableEntityType, entityId: string) => call<SignatureView[]>('GET', `${p(key)}/signatures?entityType=${entityType}&entityId=${entityId}`),

  // Phase 3: comment threads
  comments: (key: string, entityType: CommentEntityType, entityId: string) => call<CommentView[]>('GET', `${p(key)}/comments?entityType=${entityType}&entityId=${entityId}`),
  createComment: (key: string, input: CreateCommentInput) => call<CommentView>('POST', `${p(key)}/comments`, input),
  resolveComment: (key: string, id: string) => call<CommentView>('POST', `${p(key)}/comments/${id}/resolve`),
  reopenComment: (key: string, id: string) => call<CommentView>('POST', `${p(key)}/comments/${id}/reopen`),
  deleteComment: (key: string, id: string, reason: string) => call<{ ok: true }>('DELETE', `${p(key)}/comments/${id}`, { reason }),

  // Phase 3: review packages
  reviewPackages: (key: string) => call<ReviewPackageView[]>('GET', `${p(key)}/review-packages`),
  createReviewPackage: (key: string, input: CreateReviewPackageInput) => call<ReviewPackageView>('POST', `${p(key)}/review-packages`, input),
  reviewPackage: (key: string, id: string) => call<ReviewPackageView>('GET', `${p(key)}/review-packages/${id}`),
  respondReview: (key: string, id: string, input: RespondReviewInput) => call<ReviewPackageView>('POST', `${p(key)}/review-packages/${id}/respond`, input),
  closeReviewPackage: (key: string, id: string, reason?: string) => call<ReviewPackageView>('POST', `${p(key)}/review-packages/${id}/close`, { reason }),

  // Phase 3: baseline sets
  baselineSets: (key: string) => call<BaselineSetView[]>('GET', `${p(key)}/baseline-sets`),
  createBaselineSet: (key: string, input: CreateBaselineSetInput) => call<BaselineSetView>('POST', `${p(key)}/baseline-sets`, input),
  baselineSet: (key: string, id: string) => call<BaselineSetView>('GET', `${p(key)}/baseline-sets/${id}`),
  updateBaselineSet: (key: string, id: string, version: number, input: UpdateBaselineSetInput) => call<BaselineSetView>('PATCH', `${p(key)}/baseline-sets/${id}`, input, version),
  signBaselineSet: (key: string, id: string, input: SignatureRequestInput) => call<{ ok: true }>('POST', `${p(key)}/baseline-sets/${id}/sign`, input),

  // Phase 3: supporting evidence links + the optional Drive/SharePoint folder setting
  evidence: (key: string, entityType: EvidenceEntityType, entityId: string) => call<EvidenceLinkView[]>('GET', `${p(key)}/evidence?entityType=${entityType}&entityId=${entityId}`),
  createEvidence: (key: string, input: CreateEvidenceLinkInput) => call<EvidenceLinkView>('POST', `${p(key)}/evidence`, input),
  deleteEvidence: (key: string, id: string, reason: string) => call<{ ok: true }>('DELETE', `${p(key)}/evidence/${id}`, { reason }),
  evidenceConnector: (key: string) => call<ProjectEvidenceConnectorView | null>('GET', `${p(key)}/evidence-connector`),
  setEvidenceConnector: (key: string, input: SetEvidenceConnectorInput) => call<ProjectEvidenceConnectorView>('PUT', `${p(key)}/evidence-connector`, input),

  // Phase 3: saved Views (advanced query language)
  savedViews: (key: string, documentId?: string | null) => call<SavedViewView[]>('GET', `${p(key)}/views${documentId !== undefined ? `?documentId=${documentId ?? ''}` : ''}`),
  createSavedView: (key: string, input: CreateSavedViewInput) => call<SavedViewView>('POST', `${p(key)}/views`, input),
  updateSavedView: (key: string, id: string, version: number, input: UpdateSavedViewInput) => call<SavedViewView>('PATCH', `${p(key)}/views/${id}`, input, version),
  deleteSavedView: (key: string, id: string) => call<{ ok: true }>('DELETE', `${p(key)}/views/${id}`),
  validateQuery: (key: string, query: string) => call<{ ok: boolean; error?: string }>('POST', `${p(key)}/views/validate-query`, { query }),
  viewResults: (key: string, id: string) => call<ArtifactView[]>('GET', `${p(key)}/views/${id}/results`),

  // Phase 4: test runs (V&V)
  testRuns: (key: string) => call<TestRunView[]>('GET', `${p(key)}/test-runs`),
  testRun: (key: string, id: string | number) => call<TestRunDetailView>('GET', `${p(key)}/test-runs/${id}`),
  createTestRun: (key: string, input: CreateTestRunInput) => call<TestRunDetailView>('POST', `${p(key)}/test-runs`, input),
  recordResults: (key: string, id: string | number, input: RecordResultsInput) => call<TestRunDetailView>('POST', `${p(key)}/test-runs/${id}/results`, input),
  closeTestRun: (key: string, id: string | number, reason?: string) => call<TestRunDetailView>('POST', `${p(key)}/test-runs/${id}/close`, { reason }),
  importJUnit: (key: string, file: Blob, q: { name?: string; run?: string; close?: boolean }) => {
    const s = new URLSearchParams();
    if (q.name) s.set('name', q.name);
    if (q.run) s.set('run', q.run);
    if (q.close) s.set('close', 'true');
    return upload<JUnitImportView>(`${p(key)}/test-runs/import/junit?${s}`, file);
  },
  verification: (key: string, artifactKey: string) => call<ArtifactVerificationView>('GET', `${p(key)}/artifacts/${artifactKey}/verification`),

  // Phase 4: integrations
  apiTokens: (key: string) => call<ApiTokenView[]>('GET', `${p(key)}/api-tokens`),
  createApiToken: (key: string, input: CreateApiTokenInput) => call<CreatedApiTokenView>('POST', `${p(key)}/api-tokens`, input),
  revokeApiToken: (key: string, id: string, reason?: string) => call<ApiTokenView>('POST', `${p(key)}/api-tokens/${id}/revoke`, { reason }),
  webhooks: (key: string) => call<WebhookView[]>('GET', `${p(key)}/webhooks`),
  createWebhook: (key: string, input: CreateWebhookInput) => call<CreatedWebhookView>('POST', `${p(key)}/webhooks`, input),
  updateWebhook: (key: string, id: string, version: number, input: UpdateWebhookInput) => call<WebhookView>('PATCH', `${p(key)}/webhooks/${id}`, input, version),
  deleteWebhook: (key: string, id: string, reason: string) => call<{ ok: true }>('DELETE', `${p(key)}/webhooks/${id}`, { reason }),
  webhookDeliveries: (key: string, id: string) => call<WebhookDeliveryView[]>('GET', `${p(key)}/webhooks/${id}/deliveries`),
  pingWebhook: (key: string, id: string) => call<WebhookDeliveryView>('POST', `${p(key)}/webhooks/${id}/ping`),
  gitIntegration: (key: string) => call<GitIntegrationView | null>('GET', `${p(key)}/git-integration`),
  setGitIntegration: (key: string, input: SetGitIntegrationInput) => call<GitIntegrationView>('PUT', `${p(key)}/git-integration`, input),
  externalRefs: (key: string, artifactKey: string) => call<ExternalRefView[]>('GET', `${p(key)}/external-refs?artifact=${artifactKey}`),
  createExternalRef: (key: string, input: CreateExternalRefInput) => call<ExternalRefView>('POST', `${p(key)}/external-refs`, input),
  deleteExternalRef: (key: string, id: string, reason: string) => call<{ ok: true }>('DELETE', `${p(key)}/external-refs/${id}`, { reason }),

  // Phase 4: variants and branching
  features: (key: string) => call<FeatureView[]>('GET', `${p(key)}/features`),
  createFeature: (key: string, input: CreateFeatureInput) => call<FeatureView>('POST', `${p(key)}/features`, input),
  updateFeature: (key: string, featureKey: string, version: number, input: UpdateFeatureInput) => call<FeatureView>('PATCH', `${p(key)}/features/${featureKey}`, input, version),
  variants: (key: string) => call<VariantView[]>('GET', `${p(key)}/variants`),
  createVariant: (key: string, input: CreateVariantInput) => call<VariantView>('POST', `${p(key)}/variants`, input),
  updateVariant: (key: string, id: string, version: number, input: UpdateVariantInput) => call<VariantView>('PATCH', `${p(key)}/variants/${id}`, input, version),
  deleteVariant: (key: string, id: string, reason: string) => call<{ ok: true }>('DELETE', `${p(key)}/variants/${id}`, { reason }),
  variantTree: (key: string, docId: string, variantId: string) => call<DocumentTreeView & { variant: VariantView; excluded: number }>('GET', `${p(key)}/documents/${docId}/variant-tree?variant=${variantId}`),
  branchDocument: (key: string, docId: string, input: BranchDocumentInput) => call<DocumentView & { copied: number }>('POST', `${p(key)}/documents/${docId}/branch`, input),
  branchStatus: (key: string, docId: string) => call<BranchStatusView>('GET', `${p(key)}/documents/${docId}/branch-status`),
  syncBranch: (key: string, docId: string, keys: string[], reason?: string) => call<{ updated: string[]; skipped: { key: string; state: string }[] }>('POST', `${p(key)}/documents/${docId}/branch-sync`, { keys, reason }),
  createVariantBaseline: (key: string, docId: string, input: { name: string; description?: string; variantId?: string }) => call<BaselineView>('POST', `${p(key)}/documents/${docId}/baselines`, input),

  // Phase 4: ReqIF / Word / Excel
  exportDocument: (key: string, docId: string, format: InterchangeFormat, variantId?: string, template?: Blob) =>
    download(`${p(key)}/documents/${docId}/export?format=${format}${variantId ? `&variant=${variantId}` : ''}`, template ? { method: 'POST', body: template, headers: { 'Content-Type': 'application/octet-stream' } } : {}),
  importFile: (key: string, file: File, q: Record<string, string | undefined>) => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v) s.set(k, v);
    return upload<ImportReportView>(`${p(key)}/import?${s}`, file, file.name, [422]);
  },
};
