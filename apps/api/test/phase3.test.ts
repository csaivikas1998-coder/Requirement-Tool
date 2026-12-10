import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let author: Api;
let reviewer: Api;
let P: string;
const base = () => `/api/v1/projects/${P}`;

async function mk(actor: Api, itemType: string, title: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await actor.post(`${base()}/artifacts`, { itemType, title, content: doc(`${title} text`), ...extra }).expect(201);
  return r.body.key;
}
async function get(key: string) {
  return (await admin.get(`${base()}/artifacts/${key}`).expect(200)).body;
}
async function reauth(actor: Api): Promise<string> {
  const r = await actor.post('/api/v1/auth/reauth').expect(201);
  return r.body.token;
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'p3-admin');
  author = await Api.as(t, 'p3-author');
  reviewer = await Api.as(t, 'p3-reviewer');
  P = await setupProject(t, admin);
  await admin.put(`${base()}/members/p3-author`, { role: 'author' }).expect(200);
  await admin.put(`${base()}/members/p3-reviewer`, { role: 'reviewer' }).expect(200);
});
afterAll(() => t.close());

describe('workflow transitions and electronic signatures (section 4.3)', () => {
  let sys: string;

  beforeAll(async () => {
    sys = await mk(author, 'SystemReq', 'Brake within 2 seconds');
  });

  it('rejects a move with no configured edge', async () => {
    const a = await get(sys);
    const r = await author.patch(`${base()}/artifacts/${sys}`, { status: 'Verified' }, a.versionNumber);
    expect(r.status).toBe(422);
  });

  it('allows a configured edge (Draft -> In Review)', async () => {
    const a = await get(sys);
    await author.patch(`${base()}/artifacts/${sys}`, { status: 'In Review' }, a.versionNumber).expect(200);
  });

  it('requires artifact.edit_locked to enter a locked status, even with a signature', async () => {
    const a = await get(sys);
    const token = await reauth(author);
    const r = await author.patch(`${base()}/artifacts/${sys}`, { status: 'Approved', signature: { reauthToken: token, meaning: 'Approved' } }, a.versionNumber);
    expect(r.status).toBe(403); // author lacks artifact.edit_locked
  });

  it('requires a matching signature to enter Approved', async () => {
    const a = await get(sys);
    const r = await admin.patch(`${base()}/artifacts/${sys}`, { status: 'Approved' }, a.versionNumber);
    expect(r.status).toBe(422);
    expect(r.body.error.message).toMatch(/requires a "Approved" signature/);
  });

  it('rejects a stale or wrong-user reauth token', async () => {
    const a = await get(sys);
    const bad = 'f'.repeat(64);
    const r = await admin.patch(`${base()}/artifacts/${sys}`, { status: 'Approved', signature: { reauthToken: bad, meaning: 'Approved' } }, a.versionNumber);
    expect(r.status).toBe(403);
  });

  it('approves with a fresh reauth token, recording a signature bound to the new version', async () => {
    const a = await get(sys);
    const token = await reauth(admin);
    await admin.patch(`${base()}/artifacts/${sys}`, { status: 'Approved', signature: { reauthToken: token, meaning: 'Approved' } }, a.versionNumber).expect(200);
    const after = await get(sys);
    expect(after.status).toBe('Approved');
    // The signature is bound to the exact artifact_version id of the approved version.
    const versions = await admin.get(`${base()}/artifacts/${sys}/versions`).expect(200);
    const head = versions.body.find((v: { versionNumber: number }) => v.versionNumber === after.versionNumber);
    const sigs = await admin.get(`${base()}/signatures?entityType=artifact_version&entityId=${head.id}`).expect(200);
    expect(sigs.body).toHaveLength(1);
    expect(sigs.body[0]).toMatchObject({ meaning: 'Approved', reauthMethod: 'token_reauth' });
  });

  it('a reauth token can only be used once', async () => {
    const token = await reauth(admin);
    const sw = await mk(admin, 'SoftwareReq', 'Controller reacts fast');
    await admin.patch(`${base()}/artifacts/${sw}`, { status: 'In Review' }, (await get(sw)).versionNumber).expect(200);
    await admin.patch(`${base()}/artifacts/${sw}`, { status: 'Approved', signature: { reauthToken: token, meaning: 'Approved' } }, (await get(sw)).versionNumber).expect(200);
    const sw2 = await mk(admin, 'SoftwareReq', 'Another controller requirement');
    await admin.patch(`${base()}/artifacts/${sw2}`, { status: 'In Review' }, (await get(sw2)).versionNumber).expect(200);
    const replay = await admin.patch(`${base()}/artifacts/${sw2}`, { status: 'Approved', signature: { reauthToken: token, meaning: 'Approved' } }, (await get(sw2)).versionNumber);
    expect(replay.status).toBe(403);
  });

  it('blocks entering Approved while an unresolved suspect link exists', async () => {
    const stk = await mk(author, 'StakeholderReq', 'Driver can stop the car');
    const sw = await mk(author, 'SoftwareReq', 'Controller for stopping');
    const link = await author.post(`${base()}/links`, { linkType: 'derives_from', sourceKey: sw, targetKey: stk }).expect(201);
    // Change the upstream item's semantic content: this makes the link suspect.
    await author.patch(`${base()}/artifacts/${stk}`, { title: 'Driver can stop the car reliably' }, (await get(stk)).versionNumber).expect(200);
    expect((await admin.get(`${base()}/links/${link.body.id}`).expect(200)).body.isSuspect).toBe(true);
    await admin.patch(`${base()}/artifacts/${sw}`, { status: 'In Review' }, (await get(sw)).versionNumber).expect(200);
    const token = await reauth(admin);
    const blocked = await admin.patch(`${base()}/artifacts/${sw}`, { status: 'Approved', signature: { reauthToken: token, meaning: 'Approved' } }, (await get(sw)).versionNumber);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/suspect/);
  });
});

describe('comment threads', () => {
  let key: string;
  beforeAll(async () => {
    key = await mk(author, 'SystemReq', 'Needs a comment thread');
  });

  it('threads, resolves, reopens and deletes', async () => {
    const a = await get(key);
    const root = await reviewer.post(`${base()}/comments`, { entityType: 'artifact', entityId: a.artifactId, body: 'Is this testable?' }).expect(201);
    const reply = await author.post(`${base()}/comments`, { entityType: 'artifact', entityId: a.artifactId, parentCommentId: root.body.id, body: 'Yes, see the test case.' }).expect(201);
    let list = await admin.get(`${base()}/comments?entityType=artifact&entityId=${a.artifactId}`).expect(200);
    expect(list.body).toHaveLength(2);
    await author.post(`${base()}/comments/${root.body.id}/resolve`).expect(201);
    list = await admin.get(`${base()}/comments?entityType=artifact&entityId=${a.artifactId}`).expect(200);
    expect(list.body.find((c: { id: string }) => c.id === root.body.id).resolvedAt).not.toBeNull();
    await author.post(`${base()}/comments/${root.body.id}/reopen`).expect(201);
    await author.delete(`${base()}/comments/${reply.body.id}`, { reason: 'duplicate' }).expect(200);
    list = await admin.get(`${base()}/comments?entityType=artifact&entityId=${a.artifactId}`).expect(200);
    expect(list.body.find((c: { id: string }) => c.id === reply.body.id).deletedAt).not.toBeNull();
  });
});

describe('baseline sets, review packages, saved views and evidence', () => {
  let docId: string;

  beforeAll(async () => {
    const d = await author.post(`${base()}/documents`, { title: 'Phase 3 Spec' }).expect(201);
    docId = d.body.id;
    const sys = await mk(author, 'SoftwareReq', 'A traceable requirement', { attributes: { asil: 'C' } });
    await author.post(`${base()}/documents/${docId}/nodes`, { placement: { parentNodeId: null, afterNodeId: null }, artifactKey: sys }, d.body.versionNumber).expect(201);
  });

  it('creates a baseline, groups it into a baseline set, and signs the set', async () => {
    const b = await author.post(`${base()}/documents/${docId}/baselines`, { name: 'v1.0' }).expect(201);
    const set = await admin.post(`${base()}/baseline-sets`, { name: 'Release config 1.0', baselineIds: [b.body.id] }).expect(201);
    expect(set.body.members).toHaveLength(1);
    const token = await reauth(admin);
    await admin.post(`${base()}/baseline-sets/${set.body.id}/sign`, { reauthToken: token, meaning: 'Approved' }).expect(201);
  });

  it('runs a review package end to end', async () => {
    const pkg = await author.post(`${base()}/review-packages`, { name: 'Sprint review', documentIds: [docId], reviewerUsernames: ['p3-reviewer'] }).expect(201);
    expect(pkg.body.reviewers).toHaveLength(1);
    const token = await reauth(reviewer);
    await reviewer.post(`${base()}/review-packages/${pkg.body.id}/respond`, { decision: 'approved', reauthToken: token }).expect(201);
    const closed = await author.post(`${base()}/review-packages/${pkg.body.id}/close`, {}).expect(201);
    expect(closed.body.status).toBe('closed');
  });

  it('validates and runs a saved view query', async () => {
    const bad = await author.post(`${base()}/views/validate-query`, { query: 'status = ' }).expect(201);
    expect(bad.body.ok).toBe(false);
    const good = await author.post(`${base()}/views/validate-query`, { query: 'attr.asil in ("C","D")' }).expect(201);
    expect(good.body.ok).toBe(true);
    const view = await author.post(`${base()}/views`, { name: 'High ASIL', visibility: 'private', query: 'attr.asil in ("C","D")' }).expect(201);
    const results = await author.get(`${base()}/views/${view.body.id}/results`).expect(200);
    expect(results.body.some((a: { attributes: { asil?: string } }) => a.attributes.asil === 'C')).toBe(true);
  });

  it('records an evidence link and checks it against the configured folder', async () => {
    await admin.put(`${base()}/evidence-connector`, { provider: 'google_drive', folderUrl: 'https://drive.google.com/drive/folders/abc123' }).expect(200);
    const sys = await mk(author, 'SystemReq', 'Needs supporting evidence');
    const a = await get(sys);
    const inside = await author.post(`${base()}/evidence`, { entityType: 'artifact', entityId: a.artifactId, url: 'https://drive.google.com/drive/folders/abc123/report.pdf', docType: 'Test Report' }).expect(201);
    expect(inside.body.inConfiguredFolder).toBe(true);
    const outside = await author.post(`${base()}/evidence`, { entityType: 'artifact', entityId: a.artifactId, url: 'https://example.com/other.pdf' }).expect(201);
    expect(outside.body.inConfiguredFolder).toBe(false);
    const list = await admin.get(`${base()}/evidence?entityType=artifact&entityId=${a.artifactId}`).expect(200);
    expect(list.body).toHaveLength(2);
  });
});
