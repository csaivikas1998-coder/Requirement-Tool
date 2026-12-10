import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, withSql, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let P: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'imm-admin');
  P = await setupProject(t, admin);
});
afterAll(() => t.close());

describe('artifact versions are immutable', () => {
  it('every update appends a version and leaves earlier versions untouched', async () => {
    const created = await admin
      .post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'Braking', content: doc('The system shall brake.') })
      .expect(201);
    expect(created.body.key).toBe('SYS-0001');
    expect(created.headers.etag).toBe('"1"');
    const v1Hash = created.body.contentHash;

    const upd = await admin
      .patch(`/api/v1/projects/${P}/artifacts/SYS-0001`, { content: doc('The system shall brake within 2 s.'), reason: 'tighten' }, 1)
      .expect(200);
    expect(upd.body.versionNumber).toBe(2);
    expect(upd.body.contentHash).not.toBe(v1Hash);

    const versions = await admin.get(`/api/v1/projects/${P}/artifacts/SYS-0001/versions`).expect(200);
    expect(versions.body.map((v: { versionNumber: number }) => v.versionNumber)).toEqual([2, 1]);
    const v1 = await admin.get(`/api/v1/projects/${P}/artifacts/SYS-0001/versions/1`).expect(200);
    expect(v1.body.contentText).toBe('The system shall brake.');
    expect(v1.body.contentHash).toBe(v1Hash);
  });

  it('a no-op update does not create a version', async () => {
    const r = await admin.patch(`/api/v1/projects/${P}/artifacts/SYS-0001`, { title: 'Braking' }, 2).expect(200);
    expect(r.body.versionNumber).toBe(2);
  });

  it('there is no API to edit or delete a version', async () => {
    await admin.patch(`/api/v1/projects/${P}/artifacts/SYS-0001/versions/1`, { title: 'x' }).expect(404);
    await admin.delete(`/api/v1/projects/${P}/artifacts/SYS-0001/versions/1`).expect(404);
    await admin.patch(`/api/v1/projects/${P}/audit/1`, { action: 'x' }).expect(404);
    await admin.delete(`/api/v1/projects/${P}/audit/1`).expect(404);
  });

  it('the database rejects UPDATE, DELETE and TRUNCATE on history tables', async () => {
    await withSql(async (c) => {
      await expect(c.query(`UPDATE artifact_versions SET title = 'hacked'`)).rejects.toThrow(/append-only/);
      await expect(c.query(`DELETE FROM artifact_versions`)).rejects.toThrow(/append-only/);
      await expect(c.query(`TRUNCATE artifact_versions CASCADE`)).rejects.toThrow(/append-only/);
      await expect(c.query(`UPDATE audit_events SET reason = 'hacked'`)).rejects.toThrow(/append-only/);
      await expect(c.query(`DELETE FROM audit_events`)).rejects.toThrow(/append-only/);
      await expect(c.query(`TRUNCATE audit_events`)).rejects.toThrow(/append-only/);
      await expect(c.query(`DELETE FROM item_type_versions`)).rejects.toThrow(/append-only/);
      await expect(c.query(`DELETE FROM artifacts`)).rejects.toThrow(/never hard-deleted/);
      await expect(c.query(`DELETE FROM projects`)).rejects.toThrow(/never hard-deleted/);
      await expect(c.query(`TRUNCATE document_nodes CASCADE`)).rejects.toThrow(/never hard-deleted/);
      await expect(c.query(`TRUNCATE id_counters`)).rejects.toThrow(/never hard-deleted/);
    });
  });

  it('the database keeps artifact identity and head pointer consistent', async () => {
    await withSql(async (c) => {
      const pid = (await c.query('SELECT id FROM projects WHERE key = $1', [P])).rows[0].id;
      // Keys can change only before publication, and always keep the item type's prefix (numbering.test.ts covers the rest).
      await expect(c.query(`UPDATE artifacts SET key = 'STK-9999' WHERE project_id = $1 AND key = 'SYS-0001'`, [pid])).rejects.toThrow(/item type prefix/);
      await expect(c.query(`UPDATE artifacts SET project_id = gen_random_uuid() WHERE project_id = $1 AND key = 'SYS-0001'`, [pid])).rejects.toThrow(/immutable/);
      await expect(c.query(`UPDATE artifacts SET version_number = 7 WHERE key = 'SYS-0001'`)).rejects.toThrow(/advance by one/);
      // Point the head at version 1 while claiming version 2.
      await expect(
        c.query(
          `UPDATE artifacts a SET current_version_id = v.id FROM artifact_versions v
           WHERE v.artifact_id = a.id AND v.version_number = 1 AND a.key = 'SYS-0001'`,
        ),
      ).rejects.toThrow(/head must point/);
    });
  });
});

describe('soft delete', () => {
  it('keeps history, and before publication frees the highest number', async () => {
    const a = await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'Temporary' }).expect(201);
    await admin.delete(`/api/v1/projects/${P}/artifacts/${a.body.key}`, {}).expect(400); // reason is mandatory
    const del = await admin.delete(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { reason: 'duplicate' }).expect(200);
    expect(del.body.deletedAt).not.toBeNull();

    // Still readable, with its versions, and excluded from default listing.
    await admin.get(`/api/v1/projects/${P}/artifacts/${a.body.key}/versions`).expect(200);
    const list = await admin.get(`/api/v1/projects/${P}/artifacts?itemType=SystemReq`).expect(200);
    expect(list.body.items.map((x: { key: string }) => x.key)).not.toContain(a.body.key);
    const all = await admin.get(`/api/v1/projects/${P}/artifacts?itemType=SystemReq&includeDeleted=true`).expect(200);
    expect(all.body.items.map((x: { key: string }) => x.key)).toContain(a.body.key);

    // Deleted artifacts cannot be edited.
    await admin.patch(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { title: 'again' }, 1).expect(409);

    const next = await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'Next' }).expect(201);
    const n = (k: string) => Number(k.split('-')[1]);
    // The project has no baseline yet, so the deleted item's number is given out again
    // (after publication it is retired instead: see numbering.test.ts).
    expect(n(next.body.key)).toBe(n(a.body.key));
  });
});

describe('permanent IDs', () => {
  it('are unique and gap-free under concurrent creation', async () => {
    const results = await Promise.all(
      Array.from({ length: 15 }, (_, i) => admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'TestCase', title: `TC ${i}` })),
    );
    const keys = results.map((r) => r.body.key as string).sort();
    expect(new Set(keys).size).toBe(15);
    expect(keys[0]).toBe('TC-0001');
    expect(keys[14]).toBe('TC-0015');
  });

  it('are not consumed by failed creations', async () => {
    await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'Risk', title: 'bad', attributes: { severity: 'high' } }).expect(422);
    const ok = await admin.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'Risk', title: 'good', attributes: { severity: 3 } }).expect(201);
    expect(ok.body.key).toBe('RSK-0001');
  });
});

describe('content hash', () => {
  it('changes on semantic edits only', async () => {
    const a = await admin
      .post(`/api/v1/projects/${P}/artifacts`, { itemType: 'StakeholderReq', title: 'Comfort', attributes: { source: 'Workshop 1' } })
      .expect(201);
    const h1 = a.body.contentHash;
    // status, priority and non-semantic attributes ("source") do not change the hash
    const b = await admin
      .patch(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { status: 'In Review', priority: 'high', attributes: { source: 'Workshop 2' } }, 1)
      .expect(200);
    expect(b.body.versionNumber).toBe(2);
    expect(b.body.contentHash).toBe(h1);
    const c = await admin.patch(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { title: 'Cabin comfort' }, 2).expect(200);
    expect(c.body.contentHash).not.toBe(h1);
  });
});
