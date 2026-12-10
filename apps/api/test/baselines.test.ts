import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, withSql, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let author: Api;
let viewer: Api;
let P: string;
const base = () => `/api/v1/projects/${P}`;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'bl-admin');
  author = await Api.as(t, 'bl-author');
  viewer = await Api.as(t, 'bl-viewer');
  P = await setupProject(t, admin);
  await admin.put(`${base()}/members/bl-author`, { role: 'author' }).expect(200);
  await admin.put(`${base()}/members/bl-viewer`, { role: 'viewer' }).expect(200);
});
afterAll(() => t.close());

interface Row {
  nodeId: string;
  outline: string;
  artifact: { key: string; versionNumber: number; title: string; contentText: string };
}

describe('document baselines and diff', () => {
  let docId: string;
  let docVersion: number;
  let rows: Row[];
  let baselineId: string;
  let frozen: { key: string; outline: string; versionNumber: number; title: string }[];
  let tc: string;

  const tree = async () => (await author.get(`${base()}/documents/${docId}/tree`).expect(200)).body;
  const add = async (placement: { parentNodeId: string | null; afterNodeId: string | null }, create: Record<string, unknown>) => {
    const r = await author.post(`${base()}/documents/${docId}/nodes`, { placement, create }, docVersion).expect(201);
    docVersion = r.body.documentVersion;
    return r.body as { nodeId: string; artifactKey: string };
  };

  beforeAll(async () => {
    const d = await author.post(`${base()}/documents`, { title: 'System spec' }).expect(201);
    docId = d.body.id;
    docVersion = d.body.versionNumber;
    const h1 = await add({ parentNodeId: null, afterNodeId: null }, { itemType: 'Heading', title: 'Braking' });
    const r1 = await add({ parentNodeId: h1.nodeId, afterNodeId: null }, { itemType: 'SystemReq', title: 'Brake', content: doc('The vehicle shall brake within 2 s.') });
    const r2 = await add({ parentNodeId: h1.nodeId, afterNodeId: r1.nodeId }, { itemType: 'SystemReq', title: 'Warn', content: doc('The driver shall be warned.') });
    await add({ parentNodeId: h1.nodeId, afterNodeId: r2.nodeId }, { itemType: 'SystemReq', title: 'Log', content: doc('Events shall be logged.') });
    await add({ parentNodeId: null, afterNodeId: h1.nodeId }, { itemType: 'Heading', title: 'Steering' });
    tc = (await author.post(`${base()}/artifacts`, { itemType: 'TestCase', title: 'Brake test' }).expect(201)).body.key;
    await author.post(`${base()}/links`, { linkType: 'verifies', sourceKey: tc, targetKey: r1.artifactKey }).expect(201);
    rows = (await tree()).rows;
  });

  it('creating a baseline needs baseline.create and a unique name', async () => {
    await viewer.post(`${base()}/documents/${docId}/baselines`, { name: 'v1.0' }).expect(403);
    const r = await author.post(`${base()}/documents/${docId}/baselines`, { name: 'v1.0', description: 'First release' }).expect(201);
    baselineId = r.body.id;
    expect(r.body).toMatchObject({ name: 'v1.0', documentTitle: 'System spec', documentVersionNumber: docVersion, nodeCount: 5, linkCount: 1 });
    expect(r.body.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    await author.post(`${base()}/documents/${docId}/baselines`, { name: 'v1.0' }).expect(409);
    const audit = await admin.get(`${base()}/audit?entityType=baseline&entityId=${baselineId}`).expect(200);
    expect(audit.body.items[0]).toMatchObject({ action: 'baseline.created', after: { name: 'v1.0', snapshotHash: r.body.snapshotHash } });
    const bt = await viewer.get(`${base()}/baselines/${baselineId}/tree`).expect(200);
    frozen = bt.body.rows.map((x: Row) => ({ key: x.artifact.key, outline: x.outline, versionNumber: x.artifact.versionNumber, title: x.artifact.title }));
    expect(frozen.map((f) => f.outline)).toEqual(['1', '1.1', '1.2', '1.3', '2']);
    expect(bt.body.rows.map((x: Row) => x.nodeId)).toEqual(rows.map((x) => x.nodeId));
  });

  it('freezes exact versions and order after the live document is edited, reordered and pruned', async () => {
    const [, brake, warn, log] = rows;
    const cur = await author.get(`${base()}/artifacts/${brake!.artifact.key}`).expect(200);
    await author.patch(`${base()}/artifacts/${brake!.artifact.key}`, { content: doc('The vehicle shall brake within 1.5 s.') }, cur.body.versionNumber).expect(200);
    // Move "Log" to the top of the section, remove "Warn", add a new item.
    let r = await author.post(`${base()}/documents/${docId}/nodes/${log!.nodeId}/move`, { placement: { parentNodeId: rows[0]!.nodeId, afterNodeId: null } }, docVersion).expect(200);
    docVersion = r.body.documentVersion;
    r = await author.delete(`${base()}/documents/${docId}/nodes/${warn!.nodeId}`, { reason: 'merged into Brake' }, docVersion).expect(200);
    docVersion = r.body.documentVersion;
    await add({ parentNodeId: rows[0]!.nodeId, afterNodeId: brake!.nodeId }, { itemType: 'SystemReq', title: 'Hold', content: doc('The vehicle shall hold on slopes.') });

    const live = await tree();
    expect(live.rows.map((x: Row) => x.artifact.title)).toEqual(['Braking', 'Log', 'Brake', 'Hold', 'Steering']);
    const bt = await viewer.get(`${base()}/baselines/${baselineId}/tree`).expect(200);
    expect(bt.body.rows.map((x: Row) => ({ key: x.artifact.key, outline: x.outline, versionNumber: x.artifact.versionNumber, title: x.artifact.title }))).toEqual(frozen);
    expect(bt.body.rows[1].artifact.contentText).toBe('The vehicle shall brake within 2 s.');
    expect((await viewer.get(`${base()}/baselines/${baselineId}/verify`).expect(200)).body.ok).toBe(true);
  });

  it('diffs a baseline against the live document: added, removed, moved and modified with word-level changes', async () => {
    const r = await viewer.get(`${base()}/documents/${docId}/diff?from=${baselineId}&to=live`).expect(200);
    expect(r.body.from).toMatchObject({ kind: 'baseline', name: 'v1.0' });
    expect(r.body.to).toMatchObject({ kind: 'live' });
    const kinds = Object.fromEntries(r.body.entries.map((e: { key: string; kind: string }) => [e.key, e.kind]));
    const [h1, brake, warn, log, h2] = frozen;
    expect(kinds[h1!.key]).toBe('unchanged');
    expect(kinds[brake!.key]).toBe('modified');
    expect(kinds[warn!.key]).toBe('removed');
    expect(kinds[log!.key]).toBe('moved');
    expect(kinds[h2!.key]).toBe('unchanged');
    expect(r.body.summary).toEqual({ added: 1, removed: 1, modified: 1, moved: 1, unchanged: 2 });
    const b = r.body.entries.find((e: { key: string }) => e.key === brake!.key);
    expect(b.semanticChange).toBe(true);
    const body = b.changes.find((c: { field: string }) => c.field === 'body');
    expect(body.words).toEqual([
      { op: 'equal', text: 'The vehicle shall brake within ' },
      { op: 'delete', text: '2' },
      { op: 'insert', text: '1.5' },
      { op: 'equal', text: ' s.' },
    ]);
    // Display order: live order, with the removed item where it used to be (after Brake).
    expect(r.body.entries.map((e: { key: string }) => e.key).slice(0, 5)).toEqual([h1!.key, log!.key, brake!.key, warn!.key, r.body.entries[4].key]);
    // The brake change made the verifies link suspect: the link diff shows it.
    expect(r.body.links.changed).toHaveLength(1);
    expect(r.body.links.changed[0].to).toMatchObject({ sourceKey: tc, isSuspect: true });
  });

  it('diffs two baselines and an unchanged pair', async () => {
    const b2 = await author.post(`${base()}/documents/${docId}/baselines`, { name: 'v1.1' }).expect(201);
    const same = await viewer.get(`${base()}/documents/${docId}/diff?from=${b2.body.id}&to=live`).expect(200);
    expect(same.body.summary).toMatchObject({ added: 0, removed: 0, modified: 0, moved: 0 });
    const bb = await viewer.get(`${base()}/documents/${docId}/diff?from=${baselineId}&to=${b2.body.id}`).expect(200);
    expect(bb.body.summary).toEqual({ added: 1, removed: 1, modified: 1, moved: 1, unchanged: 2 });
    const list = await viewer.get(`${base()}/documents/${docId}/baselines`).expect(200);
    expect(list.body.map((x: { name: string }) => x.name)).toEqual(['v1.1', 'v1.0']);
  });

  it('baselines survive soft deletion of the document and stay verifiable', async () => {
    const d = await author.get(`${base()}/documents/${docId}`).expect(200);
    await admin.delete(`${base()}/documents/${docId}`, { reason: 'superseded' }, d.body.versionNumber).expect(200);
    const bt = await viewer.get(`${base()}/baselines/${baselineId}/tree`).expect(200);
    expect(bt.body.rows.map((x: Row) => x.artifact.title)).toEqual(frozen.map((f) => f.title));
    expect((await viewer.get(`${base()}/baselines/${baselineId}/verify`).expect(200)).body.ok).toBe(true);
    const all = await viewer.get(`${base()}/baselines`).expect(200);
    expect(all.body.map((x: { id: string }) => x.id)).toContain(baselineId);
    await viewer.get(`${base()}/documents/${docId}/diff?from=${baselineId}&to=live`).expect(404);
  });

  it('baselines are immutable: no API to change them and the database refuses', async () => {
    await admin.patch(`${base()}/baselines/${baselineId}`, { name: 'x' }).expect(404);
    await admin.delete(`${base()}/baselines/${baselineId}`).expect(404);
    await withSql(async (c) => {
      for (const tbl of ['baselines', 'baseline_nodes', 'baseline_links']) {
        await expect(c.query(`DELETE FROM ${tbl}`)).rejects.toThrow(/append-only/);
        await expect(c.query(`TRUNCATE ${tbl} CASCADE`)).rejects.toThrow(/append-only/);
      }
      await expect(c.query(`UPDATE baselines SET name = 'hacked'`)).rejects.toThrow(/append-only/);
      await expect(c.query(`UPDATE baseline_nodes SET position = position + 100`)).rejects.toThrow(/append-only/);
      await expect(c.query(`UPDATE baseline_links SET is_suspect = NOT is_suspect`)).rejects.toThrow(/append-only/);
    });
  });

  it('verify detects tampering with the pinned data', async () => {
    await withSql(async (c) => {
      await c.query('BEGIN');
      await c.query('ALTER TABLE baseline_nodes DISABLE TRIGGER baseline_nodes_append_only');
      await c.query(`UPDATE baseline_nodes SET outline = '9' WHERE baseline_id = $1 AND position = 0`, [baselineId]);
      await c.query('ALTER TABLE baseline_nodes ENABLE TRIGGER baseline_nodes_append_only');
      await c.query('COMMIT');
    });
    const v = await viewer.get(`${base()}/baselines/${baselineId}/verify`).expect(200);
    expect(v.body.ok).toBe(false);
    expect(v.body.recomputedHash).not.toBe(v.body.storedHash);
  });

  it('rejects baselines and diffs across documents and projects', async () => {
    const other = await author.post(`${base()}/documents`, { title: 'Other' }).expect(201);
    await viewer.get(`${base()}/documents/${other.body.id}/diff?from=${baselineId}&to=live`).expect(404);
    const Q = await setupProject(t, admin);
    await admin.get(`/api/v1/projects/${Q}/baselines/${baselineId}`).expect(404);
    await viewer.get(`${base()}/baselines/not-a-uuid`).expect(404);
  });
});
