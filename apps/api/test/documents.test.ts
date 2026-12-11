import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, withSql, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let P: string;

interface Row {
  nodeId: string;
  parentNodeId: string | null;
  outline: string;
  depth: number;
  usageCount: number;
  artifact: { key: string; title: string };
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'doc-admin');
  P = await setupProject(t, admin);
});
afterAll(() => t.close());

async function tree(id: string): Promise<{ version: number; rows: Row[] }> {
  const r = await admin.get(`/api/v1/projects/${P}/documents/${id}/tree`).expect(200);
  return { version: r.body.document.versionNumber, rows: r.body.rows };
}

async function add(id: string, parentNodeId: string | null, afterNodeId: string | null, create: object): Promise<string> {
  const { version } = await tree(id);
  const r = await admin.post(`/api/v1/projects/${P}/documents/${id}/nodes`, { placement: { parentNodeId, afterNodeId }, create }, version).expect(201);
  return r.body.nodeId;
}

describe('document tree', () => {
  let D: string;
  let h1: string, h2: string, r1: string, r2: string;

  it('builds an ordered outline', async () => {
    D = (await admin.post(`/api/v1/projects/${P}/documents`, { title: 'System Requirements Spec' }).expect(201)).body.id;
    h1 = await add(D, null, null, { itemType: 'Heading', title: 'Introduction' });
    h2 = await add(D, null, h1, { itemType: 'Heading', title: 'Functional requirements' });
    r1 = await add(D, h2, null, { itemType: 'SystemReq', title: 'Start', content: doc('The system shall start in under 1 s.') });
    r2 = await add(D, h2, r1, { itemType: 'SystemReq', title: 'Stop' });
    await add(D, h1, null, { itemType: 'Information', title: 'Scope', content: doc('This spec covers...') });
    // Insert between r1 and r2.
    await add(D, h2, r1, { itemType: 'SystemReq', title: 'Pause' });

    const { rows } = await tree(D);
    expect(rows.map((r) => `${r.outline} ${r.artifact.title}`)).toEqual([
      '1 Introduction',
      '1.1 Scope',
      '2 Functional requirements',
      '2.1 Start',
      '2.2 Pause',
      '2.3 Stop',
    ]);
    expect(rows.find((r) => r.artifact.title === 'Start')!.depth).toBe(1);
  });

  it('reorders and re-parents without touching artifact keys', async () => {
    const before = await tree(D);
    const keyOf = (rows: Row[], title: string) => rows.find((r) => r.artifact.title === title)!.artifact.key;
    const stopKey = keyOf(before.rows, 'Stop');
    // Move "Stop" to be the first child of "Introduction".
    await admin.post(`/api/v1/projects/${P}/documents/${D}/nodes/${r2}/move`, { placement: { parentNodeId: h1, afterNodeId: null } }, before.version).expect(200);
    const after = await tree(D);
    expect(after.rows.map((r) => `${r.outline} ${r.artifact.title}`)).toEqual([
      '1 Introduction',
      '1.1 Stop',
      '1.2 Scope',
      '2 Functional requirements',
      '2.1 Start',
      '2.2 Pause',
    ]);
    expect(keyOf(after.rows, 'Stop')).toBe(stopKey);
    expect(after.version).toBe(before.version + 1);
    // Moving does not create an artifact version.
    const a = await admin.get(`/api/v1/projects/${P}/artifacts/${stopKey}`).expect(200);
    expect(a.body.versionNumber).toBe(1);
  });

  it('refuses to create cycles', async () => {
    const { version } = await tree(D);
    await admin.post(`/api/v1/projects/${P}/documents/${D}/nodes/${h2}/move`, { placement: { parentNodeId: r1, afterNodeId: null } }, version).expect(400);
    await admin.post(`/api/v1/projects/${P}/documents/${D}/nodes/${h2}/move`, { placement: { parentNodeId: h2, afterNodeId: null } }, version).expect(400);
  });

  it('reuses one artifact in several documents', async () => {
    const D2 = (await admin.post(`/api/v1/projects/${P}/documents`, { title: 'Software Spec' }).expect(201)).body.id;
    const startKey = (await tree(D)).rows.find((r) => r.artifact.title === 'Start')!.artifact.key;
    const r = await admin
      .post(`/api/v1/projects/${P}/documents/${D2}/nodes`, { placement: { parentNodeId: null, afterNodeId: null }, artifactKey: startKey }, 1)
      .expect(201);
    expect(r.body.artifactKey).toBe(startKey);
    // Placing it twice in the same document is refused.
    await admin.post(`/api/v1/projects/${P}/documents/${D2}/nodes`, { placement: { parentNodeId: null, afterNodeId: null }, artifactKey: startKey }, 2).expect(409);

    // An edit through one document shows in the other (it is the same artifact).
    await admin.patch(`/api/v1/projects/${P}/artifacts/${startKey}`, { title: 'Start-up' }, 1).expect(200);
    const t2 = await tree(D2);
    expect(t2.rows[0]!.artifact.title).toBe('Start-up');
    expect(t2.rows[0]!.usageCount).toBe(2);
    const art = await admin.get(`/api/v1/projects/${P}/artifacts/${startKey}`).expect(200);
    expect(art.body.documents).toHaveLength(2);
  });

  it('removes subtrees softly and only deletes artifacts no longer used', async () => {
    const before = await tree(D);
    const startKey = before.rows.find((r) => r.artifact.title === 'Start-up')!.artifact.key;
    const pauseKey = before.rows.find((r) => r.artifact.title === 'Pause')!.artifact.key;
    // Cannot delete an artifact that is still placed in a document.
    await admin.delete(`/api/v1/projects/${P}/artifacts/${pauseKey}`, { reason: 'x' }).expect(409);

    const r = await admin
      .delete(`/api/v1/projects/${P}/documents/${D}/nodes/${h2}`, { reason: 'restructure', deleteArtifacts: true }, before.version)
      .expect(200);
    expect(r.body.removed).toHaveLength(3);
    // "Start-up" is still used by the Software Spec, so only the heading and Pause are deleted.
    expect(r.body.deletedArtifacts.sort()).toEqual([before.rows.find((x) => x.nodeId === h2)!.artifact.key, pauseKey].sort());
    const after = await tree(D);
    expect(after.rows.map((x) => x.artifact.title)).toEqual(['Introduction', 'Stop', 'Scope']);
    const still = await admin.get(`/api/v1/projects/${P}/artifacts/${startKey}`).expect(200);
    expect(still.body.deletedAt).toBeNull();

    // Removed nodes are still in the database.
    await withSql(async (c) => {
      const { rows } = await c.query(`SELECT count(*)::int AS n FROM document_nodes WHERE document_id = $1 AND removed_at IS NOT NULL`, [D]);
      expect(rows[0].n).toBe(3);
      await expect(c.query(`DELETE FROM document_nodes WHERE document_id = $1`, [D])).rejects.toThrow(/never hard-deleted/);
      await expect(c.query(`UPDATE document_nodes SET removed_at = NULL WHERE document_id = $1`, [D])).rejects.toThrow(/stay removed/);
    });
  });

  it('rejects placements outside the document', async () => {
    const other = (await admin.post(`/api/v1/projects/${P}/documents`, { title: 'Other' }).expect(201)).body.id;
    await admin
      .post(`/api/v1/projects/${P}/documents/${other}/nodes`, { placement: { parentNodeId: h1, afterNodeId: null }, create: { itemType: 'Heading', title: 'x' } }, 1)
      .expect(400);
  });
});

describe('item type schemas', () => {
  it('lets schemas grow and versions them', async () => {
    const cur = await admin.get(`/api/v1/projects/${P}/item-types/SystemReq`).expect(200);
    const def = cur.body.definition;
    const next = { ...def, attributes: [...def.attributes, { key: 'rationale', label: 'Rationale', type: 'text', semantic: false }] };
    const r = await admin.patch(`/api/v1/projects/${P}/item-types/SystemReq`, { definition: next }, cur.body.schemaVersion).expect(200);
    expect(r.body.schemaVersion).toBe(cur.body.schemaVersion + 1);
    const a = await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'With rationale', attributes: { rationale: 'because' } }).expect(201);
    expect(a.body.itemTypeSchemaVersion).toBe(r.body.schemaVersion);
  });

  it('refuses changes that would invalidate existing data', async () => {
    const cur = await admin.get(`/api/v1/projects/${P}/item-types/SystemReq`).expect(200);
    const def = cur.body.definition;
    const bad = {
      ...def,
      statuses: def.statuses.filter((s: string) => s !== 'Verified'),
      transitions: def.transitions.filter((t: { from: string; to: string }) => t.from !== 'Verified' && t.to !== 'Verified'),
      entryRules: Object.fromEntries(Object.entries(def.entryRules).filter(([s]) => s !== 'Verified')),
      attributes: def.attributes.slice(1),
    };
    const r = await admin.patch(`/api/v1/projects/${P}/item-types/SystemReq`, { definition: bad }, cur.body.schemaVersion).expect(422);
    expect(r.body.error.details.join('\n')).toMatch(/cannot be removed/);
  });

  it('creates custom item types with their own key prefix', async () => {
    await admin
      .post(`/api/v1/projects/${P}/item-types`, {
        key: 'Hazard',
        prefix: 'HAZ',
        definition: { name: 'Hazard', presentation: 'requirement', statuses: ['Open', 'Closed'], initialStatus: 'Open', attributes: [{ key: 'asil', label: 'ASIL', type: 'enum', options: ['A', 'B'], required: true }] },
      })
      .expect(201);
    await admin.post(`/api/v1/projects/${P}/item-types`, { key: 'Hazard2', prefix: 'HAZ', definition: { name: 'x', presentation: 'text', statuses: ['A'], initialStatus: 'A' } }).expect(409);
    await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'Hazard', title: 'Fire' }).expect(422);
    const h = await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'Hazard', title: 'Fire', attributes: { asil: 'B' } }).expect(201);
    expect(h.body.key).toBe('HAZ-0001');
  });
});
