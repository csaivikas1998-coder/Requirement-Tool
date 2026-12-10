import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, withSql, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let author: Api;
let viewer: Api;
let reviewer: Api;
let P: string;
const base = () => `/api/v1/projects/${P}`;

async function mk(api: Api, itemType: string, title: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await api.post(`${base()}/artifacts`, { itemType, title, content: doc(`${title} text`), ...extra }).expect(201);
  return r.body.key;
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'lnk-admin');
  author = await Api.as(t, 'lnk-author');
  viewer = await Api.as(t, 'lnk-viewer');
  reviewer = await Api.as(t, 'lnk-reviewer');
  P = await setupProject(t, admin);
  await admin.put(`${base()}/members/lnk-author`, { role: 'author' }).expect(200);
  await admin.put(`${base()}/members/lnk-viewer`, { role: 'viewer' }).expect(200);
  await admin.put(`${base()}/members/lnk-reviewer`, { role: 'reviewer' }).expect(200);
});
afterAll(() => t.close());

describe('link types', () => {
  it('new projects get the default typed, bidirectional link types', async () => {
    const r = await viewer.get(`${base()}/link-types`).expect(200);
    const byKey = Object.fromEntries(r.body.map((x: { key: string; reverseName: string }) => [x.key, x.reverseName]));
    expect(byKey).toEqual({
      satisfies: 'satisfied by',
      derives_from: 'derived to',
      verifies: 'verified by',
      mitigates: 'mitigated by',
      implements: 'implemented by',
    });
  });

  it('only admins manage link types; changes are audited and keys are immutable', async () => {
    await author.post(`${base()}/link-types`, { key: 'refines', name: 'refines', reverseName: 'refined by' }).expect(403);
    const c = await admin.post(`${base()}/link-types`, { key: 'refines', name: 'refines', reverseName: 'refined by', suspectOnSourceChange: false }).expect(201);
    expect(c.body.suspectOnSourceChange).toBe(false);
    await admin.post(`${base()}/link-types`, { key: 'refines', name: 'x', reverseName: 'y' }).expect(409);
    await admin.patch(`${base()}/link-types/refines`, { name: 'refines (v2)' }).expect(428);
    const u = await admin.patch(`${base()}/link-types/refines`, { name: 'refines (v2)' }, 1).expect(200);
    expect(u.body.versionNumber).toBe(2);
    await admin.patch(`${base()}/link-types/refines`, { name: 'stale' }, 1).expect(412);
    const audit = await admin.get(`${base()}/audit?entityType=link_type&entityId=refines`).expect(200);
    expect(audit.body.items.map((e: { action: string }) => e.action)).toEqual(['link_type.updated', 'link_type.created']);
    await withSql(async (c) => {
      await expect(c.query(`UPDATE link_types SET key = 'other' WHERE key = 'refines'`)).rejects.toThrow(/immutable/);
      await expect(c.query(`DELETE FROM link_types`)).rejects.toThrow(/never hard-deleted/);
    });
  });
});

describe('links', () => {
  let sys: string;
  let sw: string;
  let linkId: string;

  it('creates a typed link visible from both ends, recording both versions', async () => {
    sys = await mk(author, 'SystemReq', 'Brake on demand');
    sw = await mk(author, 'SoftwareReq', 'Brake controller');
    const r = await author.post(`${base()}/links`, { linkType: 'satisfies', sourceKey: sw, targetKey: sys }).expect(201);
    linkId = r.body.id;
    expect(r.headers.etag).toBe('"1"');
    expect(r.body).toMatchObject({ linkType: 'satisfies', name: 'satisfies', reverseName: 'satisfied by', isSuspect: false, sourceTrackedVersion: 1, targetTrackedVersion: 1 });
    expect(r.body.source.key).toBe(sw);
    expect(r.body.target.key).toBe(sys);

    const fromSys = await viewer.get(`${base()}/artifacts/${sys}/links`).expect(200);
    expect(fromSys.body.incoming.map((l: { id: string }) => l.id)).toEqual([linkId]);
    expect(fromSys.body.outgoing).toEqual([]);
    const fromSw = await viewer.get(`${base()}/artifacts/${sw}/links`).expect(200);
    expect(fromSw.body.outgoing.map((l: { id: string }) => l.id)).toEqual([linkId]);

    const audit = await admin.get(`${base()}/audit?entityType=link&entityId=${linkId}`).expect(200);
    expect(audit.body.items[0]).toMatchObject({ action: 'link.created', after: { linkType: 'satisfies', source: sw, target: sys } });
  });

  it('rejects duplicates, self links, unknown ends and unknown types', async () => {
    await author.post(`${base()}/links`, { linkType: 'satisfies', sourceKey: sw, targetKey: sys }).expect(409);
    await author.post(`${base()}/links`, { linkType: 'satisfies', sourceKey: sw, targetKey: sw }).expect(400);
    await author.post(`${base()}/links`, { linkType: 'satisfies', sourceKey: sw, targetKey: 'SYS-9999' }).expect(404);
    await author.post(`${base()}/links`, { linkType: 'nope', sourceKey: sw, targetKey: sys }).expect(404);
    // A different type between the same pair is a different link.
    await author.post(`${base()}/links`, { linkType: 'implements', sourceKey: sw, targetKey: sys }).expect(201);
  });

  it('viewers and reviewers cannot create, delete or clear links', async () => {
    await viewer.post(`${base()}/links`, { linkType: 'derives_from', sourceKey: sw, targetKey: sys }).expect(403);
    await reviewer.post(`${base()}/links`, { linkType: 'derives_from', sourceKey: sw, targetKey: sys }).expect(403);
    await viewer.delete(`${base()}/links/${linkId}`, { reason: 'x' }, 1).expect(403);
    await reviewer.post(`${base()}/links/${linkId}/clear-suspect`, { rationale: 'x' }, 1).expect(403);
  });

  it('deleting a link is soft, needs a reason and the current version, and is final', async () => {
    const extra = await author.post(`${base()}/links`, { linkType: 'derives_from', sourceKey: sw, targetKey: sys }).expect(201);
    await author.delete(`${base()}/links/${extra.body.id}`, {}, 1).expect(400);
    await author.delete(`${base()}/links/${extra.body.id}`, { reason: 'wrong type' }).expect(428);
    const d = await author.delete(`${base()}/links/${extra.body.id}`, { reason: 'wrong type' }, 1).expect(200);
    expect(d.body.deletedAt).not.toBeNull();
    await author.delete(`${base()}/links/${extra.body.id}`, { reason: 'again' }, 2).expect(409);
    const live = await viewer.get(`${base()}/links?artifact=${sw}&type=derives_from`).expect(200);
    expect(live.body).toEqual([]);
    // It can be re-created as a new link.
    await author.post(`${base()}/links`, { linkType: 'derives_from', sourceKey: sw, targetKey: sys }).expect(201);
    await withSql(async (c) => {
      await expect(c.query(`DELETE FROM links WHERE id = $1`, [extra.body.id])).rejects.toThrow(/never hard-deleted/);
      await expect(c.query(`UPDATE links SET deleted_at = NULL, deleted_by = NULL, version_number = version_number + 1 WHERE id = $1`, [extra.body.id])).rejects.toThrow(/deleted links cannot be changed/);
      await expect(c.query(`UPDATE links SET source_id = target_id, version_number = version_number + 1 WHERE id = $1`, [linkId])).rejects.toThrow(/immutable/);
      await expect(c.query(`TRUNCATE links CASCADE`)).rejects.toThrow(/never hard-deleted/);
    });
  });

  it('a link whose source is locked can only be changed by users who may edit locked items', async () => {
    const approved = await mk(admin, 'SoftwareReq', 'Approved SW', { status: 'Approved' });
    await author.post(`${base()}/links`, { linkType: 'satisfies', sourceKey: approved, targetKey: sys }).expect(403);
    // Linking *to* an approved item is fine.
    const tc = await mk(author, 'TestCase', 'Check approved SW');
    await author.post(`${base()}/links`, { linkType: 'verifies', sourceKey: tc, targetKey: approved }).expect(201);
    const l = await admin.post(`${base()}/links`, { linkType: 'satisfies', sourceKey: approved, targetKey: sys }).expect(201);
    await author.delete(`${base()}/links/${l.body.id}`, { reason: 'no' }, 1).expect(403);
  });

  it('links cannot cross projects', async () => {
    const other = await setupProject(t, admin);
    const foreign = await admin.post(`/api/v1/projects/${other}/artifacts`, { itemType: 'SystemReq', title: 'Elsewhere' }).expect(201);
    await withSql(async (c) => {
      const ids = await c.query(
        `SELECT (SELECT id FROM artifacts WHERE key = $1 AND project_id = (SELECT id FROM projects WHERE key = $3)) AS a,
                (SELECT id FROM artifacts WHERE key = $2 AND project_id = (SELECT id FROM projects WHERE key = $4)) AS b`,
        [sw, foreign.body.key, P, other],
      );
      const { a, b } = ids.rows[0];
      await expect(
        c.query(
          `INSERT INTO links (project_id, link_type_id, source_id, target_id, source_version_id, source_content_hash, target_version_id, target_content_hash, created_by, updated_by)
           SELECT p.id, lt.id, $1, $2, sa.current_version_id, repeat('0', 64), ta.current_version_id, repeat('0', 64), p.created_by, p.created_by
             FROM projects p JOIN link_types lt ON lt.project_id = p.id AND lt.key = 'satisfies'
             JOIN artifacts sa ON sa.id = $1 JOIN artifacts ta ON ta.id = $2 WHERE p.key = $3`,
          [a, b, P],
        ),
      ).rejects.toThrow(/same project|belong to the link's project/);
    });
  });

  it('deleting an artifact soft-deletes its links with the same reason, each audited', async () => {
    const a = await mk(author, 'SoftwareReq', 'Short-lived');
    const l1 = await author.post(`${base()}/links`, { linkType: 'satisfies', sourceKey: a, targetKey: sys }).expect(201);
    await author.delete(`${base()}/artifacts/${a}`, { reason: 'obsolete' }).expect(200);
    const l = await viewer.get(`${base()}/links/${l1.body.id}`).expect(200);
    expect(l.body.deletedAt).not.toBeNull();
    const audit = await admin.get(`${base()}/audit?entityType=link&entityId=${l1.body.id}`).expect(200);
    expect(audit.body.items[0]).toMatchObject({ action: 'link.deleted', reason: 'obsolete', after: { becauseArtifactDeleted: a } });
    await author.post(`${base()}/links`, { linkType: 'satisfies', sourceKey: a, targetKey: sys }).expect(409);
  });

  it('the document tree shows link and suspect counts per row', async () => {
    const d = await author.post(`${base()}/documents`, { title: 'Links doc' }).expect(201);
    await author.post(`${base()}/documents/${d.body.id}/nodes`, { placement: { parentNodeId: null, afterNodeId: null }, artifactKey: sys }, 1).expect(201);
    const tree = await viewer.get(`${base()}/documents/${d.body.id}/tree`).expect(200);
    expect(tree.body.rows[0].links).toEqual({ outgoing: 0, incoming: 4, suspect: 0 });
  });
});
