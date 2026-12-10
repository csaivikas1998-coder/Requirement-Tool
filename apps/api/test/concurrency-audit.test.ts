import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, withSql, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let P: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'cc-admin');
  P = await setupProject(t, admin);
});
afterAll(() => t.close());

describe('optimistic locking', () => {
  it('requires If-Match and rejects stale versions', async () => {
    const a = await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SoftwareReq', title: 'Lock me' }).expect(201);
    const key = a.body.key;
    await admin.patch(`/api/v1/projects/${P}/artifacts/${key}`, { title: 'no etag' }).expect(428);
    await admin.patch(`/api/v1/projects/${P}/artifacts/${key}`, { title: 'one' }, 1).expect(200);
    const stale = await admin.patch(`/api/v1/projects/${P}/artifacts/${key}`, { title: 'stale' }, 1).expect(412);
    expect(stale.body.error.details.currentVersion).toBe(2);
  });

  it('lets exactly one of two concurrent edits of the same version win', async () => {
    const a = await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SoftwareReq', title: 'Race' }).expect(201);
    const [x, y] = await Promise.all([
      admin.patch(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { title: 'Race A' }, 1),
      admin.patch(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { title: 'Race B' }, 1),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 412]);
    const versions = await admin.get(`/api/v1/projects/${P}/artifacts/${a.body.key}/versions`).expect(200);
    expect(versions.body).toHaveLength(2);
  });

  it('protects document structure too', async () => {
    const d = await admin.post(`/api/v1/projects/${P}/documents`, { title: 'Concurrent doc' }).expect(201);
    const add = (v: number) =>
      admin.post(
        `/api/v1/projects/${P}/documents/${d.body.id}/nodes`,
        { placement: { parentNodeId: null, afterNodeId: null }, create: { itemType: 'Information', title: 'Intro' } },
        v,
      );
    const [x, y] = await Promise.all([add(1), add(1)]);
    expect([x.status, y.status].sort()).toEqual([201, 412]);
    const tree = await admin.get(`/api/v1/projects/${P}/documents/${d.body.id}/tree`).expect(200);
    expect(tree.body.rows).toHaveLength(1);
    // The losing request rolled back completely, including its artifact and key.
    const infos = await admin.get(`/api/v1/projects/${P}/artifacts?itemType=Information`).expect(200);
    expect(infos.body.total).toBe(1);
  });
});

describe('audit log', () => {
  it('records every mutation with before/after and actor', async () => {
    const a = await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'Audited', content: doc('v1') }).expect(201);
    await admin.patch(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { content: doc('v2'), reason: 'clarify' }, 1).expect(200);
    await admin.delete(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { reason: 'obsolete' }).expect(200);
    const log = await admin.get(`/api/v1/projects/${P}/audit?entityType=artifact&entityId=${a.body.key}`).expect(200);
    expect(log.body.items.map((e: { action: string }) => e.action)).toEqual(['artifact.deleted', 'artifact.updated', 'artifact.created']);
    const upd = log.body.items[1];
    expect(upd.actor.username).toBe('cc-admin');
    expect(upd.reason).toBe('clarify');
    expect(upd.before.versionNumber).toBe(1);
    expect(upd.after.versionNumber).toBe(2);
    expect(upd.after.semanticChange).toBe(true);
    expect(log.body.items[0].reason).toBe('obsolete');
  });

  it('records project setup, membership and schema changes', async () => {
    const log = await admin.get(`/api/v1/projects/${P}/audit?limit=500`).expect(200);
    const actions = new Set(log.body.items.map((e: { action: string }) => e.action));
    for (const a of ['project.created', 'member.set', 'item_type.created']) expect(actions).toContain(a);
  });

  it('writes nothing when the change is rejected', async () => {
    const before = (await admin.get(`/api/v1/projects/${P}/audit`).expect(200)).body.total;
    await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'x', attributes: { nope: 1 } }).expect(422);
    await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'x', status: 'Imaginary' }).expect(422);
    const after = (await admin.get(`/api/v1/projects/${P}/audit`).expect(200)).body.total;
    expect(after).toBe(before);
  });

  it('forms a verifiable hash chain that detects tampering', async () => {
    const ok = await admin.get(`/api/v1/projects/${P}/audit/verify`).expect(200);
    expect(ok.body.ok).toBe(true);
    expect(ok.body.checked).toBeGreaterThan(5);

    // Simulate a DBA bypassing the append-only trigger to rewrite history.
    await withSql(async (c) => {
      const { rows } = await c.query(`SELECT id FROM projects WHERE key = $1`, [P]);
      await c.query('BEGIN');
      await c.query('ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only');
      await c.query(`UPDATE audit_events SET reason = 'rewritten' WHERE project_id = $1 AND seq = 3`, [rows[0].id]);
      await c.query('ALTER TABLE audit_events ENABLE TRIGGER audit_events_append_only');
      await c.query('COMMIT');
    });
    const broken = await admin.get(`/api/v1/projects/${P}/audit/verify`).expect(200);
    expect(broken.body.ok).toBe(false);
    expect(broken.body.firstBrokenSeq).toBe(3);
  });
});
