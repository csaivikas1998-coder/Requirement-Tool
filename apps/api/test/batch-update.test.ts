import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let author: Api;
let viewer: Api;
let P: string;
const base = () => `/api/v1/projects/${P}`;

async function mk(title: string, itemType = 'StakeholderReq'): Promise<{ key: string; version: number }> {
  const r = await author.post(`${base()}/artifacts`, { itemType, title, content: doc(`${title} text`) }).expect(201);
  return { key: r.body.key, version: r.body.versionNumber };
}
const get = async (key: string) => (await author.get(`${base()}/artifacts/${key}`).expect(200)).body;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'bat-admin');
  author = await Api.as(t, 'bat-author');
  viewer = await Api.as(t, 'bat-viewer');
  P = await setupProject(t, admin);
  await admin.put(`${base()}/members/bat-author`, { role: 'author' }).expect(200);
  await admin.put(`${base()}/members/bat-viewer`, { role: 'viewer' }).expect(200);
});
afterAll(() => t.close());

describe('batch update (grid fill and paste)', () => {
  it('applies every edit as its own version with its own audit entry', async () => {
    const a = await mk('One');
    const b = await mk('Two');
    const c = await mk('Three');
    const r = await author
      .post(`${base()}/artifacts/batch-update`, {
        reason: 'Grid fill',
        items: [a, b, c].map((x) => ({ key: x.key, version: x.version, patch: { attributes: { source: 'Workshop 1' } } })),
      })
      .expect(200);
    expect(r.body.updated).toEqual([a.key, b.key, c.key]);
    for (const x of [a, b, c]) {
      const now = await get(x.key);
      expect(now.versionNumber).toBe(2);
      expect(now.attributes.source).toBe('Workshop 1');
    }
    const audit = await admin.get(`${base()}/audit?entityType=artifact&entityId=${b.key}`).expect(200);
    const upd = audit.body.items.filter((e: { action: string }) => e.action === 'artifact.updated');
    expect(upd).toHaveLength(1);
    expect(upd[0].reason).toBe('Grid fill');
  });

  it('skips items the edit would not change', async () => {
    const a = await mk('Same');
    await author.post(`${base()}/artifacts/batch-update`, { items: [{ ...a, patch: { attributes: { source: 'X' } } }] }).expect(200);
    const r = await author.post(`${base()}/artifacts/batch-update`, { items: [{ key: a.key, version: 2, patch: { attributes: { source: 'X' } } }] }).expect(200);
    expect(r.body).toEqual({ updated: [], unchanged: [a.key] });
    expect((await get(a.key)).versionNumber).toBe(2);
  });

  it('changes nothing when one item fails (stale version)', async () => {
    const a = await mk('Fresh');
    const b = await mk('Stale');
    await author.patch(`${base()}/artifacts/${b.key}`, { priority: 'high' }, b.version).expect(200);
    await author
      .post(`${base()}/artifacts/batch-update`, {
        items: [a, b].map((x) => ({ key: x.key, version: x.version, patch: { attributes: { source: 'Y' } } })),
      })
      .expect(412);
    expect((await get(a.key)).versionNumber).toBe(1);
    expect((await get(a.key)).attributes.source).toBeUndefined();
  });

  it('changes nothing when one item is locked for the user', async () => {
    const a = await mk('Open');
    const b = await mk('Approved one');
    await admin.patch(`${base()}/artifacts/${b.key}`, { status: 'In Review' }, b.version).expect(200);
    const { token } = (await admin.post('/api/v1/auth/reauth').expect(201)).body;
    await admin.patch(`${base()}/artifacts/${b.key}`, { status: 'Approved', signature: { reauthToken: token, meaning: 'Approved' } }, b.version + 1).expect(200);
    await author
      .post(`${base()}/artifacts/batch-update`, {
        items: [a, { key: b.key, version: 3 }].map((x) => ({ key: x.key, version: x.version, patch: { attributes: { source: 'Z' } } })),
      })
      .expect(403);
    expect((await get(a.key)).versionNumber).toBe(1);
  });

  it('rejects invalid attribute values and duplicate items', async () => {
    const a = await mk('Typed');
    await author.post(`${base()}/artifacts/batch-update`, { items: [{ ...a, patch: { priority: 'urgent!' } }] }).expect(400);
    await author.post(`${base()}/artifacts/batch-update`, { items: [{ ...a, patch: { title: 'x' } }, { ...a, patch: { title: 'y' } }] }).expect(400);
  });

  it('needs edit permission', async () => {
    const a = await mk('Viewer cannot');
    await viewer.post(`${base()}/artifacts/batch-update`, { items: [{ ...a, patch: { title: 'nope' } }] }).expect(403);
  });
});
