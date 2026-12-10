import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, setupProject, withSql, type TestApp } from './helpers';

/**
 * Item IDs: a prefix per item type plus a counter per project, starting at 0001.
 * Before the project is published (its first baseline) an admin can change IDs and a
 * deleted item's number is freed. From publication on IDs are frozen, numbering
 * continues after the highest number ever used, and deleted IDs are retired.
 */
let t: TestApp;
let admin: Api;
let author: Api;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'numbering-admin');
  author = await Api.as(t, 'numbering-author');
});
afterAll(() => t.close());

const base = (p: string) => `/api/v1/projects/${p}`;

async function project(): Promise<string> {
  const p = await setupProject(t, admin);
  await admin.put(`${base(p)}/members/numbering-author`, { role: 'author' }).expect(200);
  return p;
}

async function createSys(p: string, title: string): Promise<string> {
  return (await admin.post(`${base(p)}/artifacts`, { itemType: 'SystemReq', title }).expect(201)).body.key;
}

async function nextKey(p: string, itemType = 'SystemReq'): Promise<string | undefined> {
  const r = await admin.get(`${base(p)}/item-types`).expect(200);
  return (r.body as { key: string; nextKey?: string }[]).find((x) => x.key === itemType)?.nextKey;
}

const del = (p: string, key: string) => admin.delete(`${base(p)}/artifacts/${key}`, { reason: 'test' }).expect(200);
const renumber = (who: Api, p: string, key: string, newKey: string) => who.post(`${base(p)}/artifacts/${key}/renumber`, { newKey, reason: 'tidy numbering' });

async function publish(p: string): Promise<void> {
  const d = (await admin.post(`${base(p)}/documents`, { title: 'Spec' }).expect(201)).body.id;
  await admin.post(`${base(p)}/documents/${d}/baselines`, { name: 'v1.0' }).expect(201);
}

describe('item numbering', () => {
  it('numbers each project from 0001, independently of other projects', async () => {
    const trial = await project();
    expect(await createSys(trial, 'Trial requirement')).toBe('SYS-0001');
    expect(await createSys(trial, 'Second trial requirement')).toBe('SYS-0002');

    const aeb = await project();
    expect(await nextKey(aeb)).toBe('SYS-0001');
    expect(await createSys(aeb, 'Detect vehicles ahead')).toBe('SYS-0001');
    expect(await createSys(trial, 'Third trial requirement')).toBe('SYS-0003');
    expect(await createSys(aeb, 'Collision warning')).toBe('SYS-0002');
    expect(await nextKey(aeb)).toBe('SYS-0003');
    expect(await nextKey(trial)).toBe('SYS-0004');
  });
});

describe('before publication', () => {
  it('lets an admin fix numbering after an item created by mistake (the AEB case)', async () => {
    const p = await project();
    expect(await createSys(p, 'Detection (should have been a heading)')).toBe('SYS-0001');
    expect(await createSys(p, 'Detect vehicles ahead')).toBe('SYS-0002');
    await del(p, 'SYS-0001');
    const r = await renumber(admin, p, 'SYS-0002', 'SYS-0001').expect(200);
    expect(r.body.key).toBe('SYS-0001');
    expect(r.body.title).toBe('Detect vehicles ahead');
    expect(await nextKey(p)).toBe('SYS-0002');
    expect(await createSys(p, 'Collision warning')).toBe('SYS-0002');

    // The live item wins a lookup by key; the change is in the audit log.
    expect((await admin.get(`${base(p)}/artifacts/SYS-0001`).expect(200)).body.title).toBe('Detect vehicles ahead');
    const log = await admin.get(`${base(p)}/audit?entityType=artifact&entityId=SYS-0001`).expect(200);
    const ev = log.body.items.find((e: { action: string }) => e.action === 'artifact.renumbered');
    expect(ev.before).toEqual({ key: 'SYS-0002' });
    expect(ev.after).toEqual({ key: 'SYS-0001' });
    expect(ev.reason).toBe('tidy numbering');
  });

  it('frees the highest number when its item is deleted', async () => {
    const p = await project();
    await createSys(p, 'a');
    await createSys(p, 'b');
    await del(p, 'SYS-0002');
    expect(await nextKey(p)).toBe('SYS-0002');
    expect(await createSys(p, 'c')).toBe('SYS-0002');
  });

  it('never lets a deleted item block an ID, whatever its number', async () => {
    const p = await project();
    await createSys(p, 'one');
    await createSys(p, 'two (mistake)');
    await createSys(p, 'three');
    await del(p, 'SYS-0002'); // not the highest
    expect(await nextKey(p)).toBe('SYS-0004'); // new items follow the highest live number
    await renumber(admin, p, 'SYS-0003', 'SYS-0002').expect(200); // the deleted number is free
    expect(await nextKey(p)).toBe('SYS-0003');
  });

  it('keeps other items unchanged when one is deleted', async () => {
    const p = await project();
    await createSys(p, 'first');
    await createSys(p, 'kept');
    await del(p, 'SYS-0001');
    expect((await admin.get(`${base(p)}/artifacts/SYS-0002`).expect(200)).body.title).toBe('kept');
  });

  it('names the document when the item holding the ID is placed in one', async () => {
    const p = await project();
    const d = (await admin.post(`${base(p)}/documents`, { title: 'AEB spec' }).expect(201)).body.id;
    await admin.post(`${base(p)}/documents/${d}/nodes`, { placement: { parentNodeId: null, afterNodeId: null }, create: { itemType: 'SystemReq', title: 'Avoid collisions' } }, 1).expect(201);
    await createSys(p, 'Detect vehicles ahead');
    const r = await renumber(admin, p, 'SYS-0002', 'SYS-0001').expect(409);
    expect(r.body.error.message).toContain('"AEB spec"');
    expect(r.body.error.details.holder.documents).toEqual([{ id: d, title: 'AEB spec' }]);
  });

  it('checks who may renumber and which IDs are allowed', async () => {
    const p = await project();
    await createSys(p, 'a');
    await createSys(p, 'b');
    await renumber(author, p, 'SYS-0002', 'SYS-0005').expect(403);
    // Held by a live item: the error names it so the user can go and look.
    const taken = await renumber(admin, p, 'SYS-0002', 'SYS-0001').expect(409);
    expect(taken.body.error.message).toContain('"a"');
    expect(taken.body.error.details.holder).toMatchObject({ key: 'SYS-0001', title: 'a', status: 'Draft', documents: [] });
    await renumber(admin, p, 'SYS-0002', 'STK-0009').expect(422); // prefix belongs to the type
    await renumber(admin, p, 'SYS-0002', 'SYS-0000').expect(422);
    await renumber(admin, p, 'SYS-0002', 'SYS-12').expect(400);
    await renumber(admin, p, 'SYS-0002', 'SYS-0010').expect(200);
    expect(await nextKey(p)).toBe('SYS-0011');
  });
});

describe('after publication (first baseline)', () => {
  it('freezes IDs, continues numbering and retires deleted IDs', async () => {
    const p = await project();
    await createSys(p, 'a');
    await createSys(p, 'b');
    await createSys(p, 'c');
    await del(p, 'SYS-0003'); // deleted before publication: frees 0003 for now
    expect(await nextKey(p)).toBe('SYS-0003');
    expect((await admin.get(base(p)).expect(200)).body.publishedAt).toBeNull();

    await publish(p);
    expect((await admin.get(base(p)).expect(200)).body.publishedAt).not.toBeNull();
    // Numbering continues after the highest number ever used, deleted ones included.
    expect(await nextKey(p)).toBe('SYS-0004');
    await renumber(admin, p, 'SYS-0002', 'SYS-0009').expect(409);

    await del(p, 'SYS-0002');
    expect(await createSys(p, 'd')).toBe('SYS-0004');
    expect((await admin.get(`${base(p)}/artifacts/retired`).expect(200)).body.keys).toEqual(['SYS-0002', 'SYS-0003']);

    // The database enforces it too, whatever the application does.
    await withSql(async (c) => {
      const pid = (await c.query('SELECT id FROM projects WHERE key = $1', [p])).rows[0].id;
      await expect(c.query(`UPDATE artifacts SET key = 'SYS-0099' WHERE project_id = $1 AND key = 'SYS-0001'`, [pid])).rejects.toThrow(/frozen/);
      await expect(c.query(`UPDATE id_counters SET last_value = 1 WHERE project_id = $1 AND prefix = 'SYS'`, [pid])).rejects.toThrow(/forward/);
      await expect(c.query(`UPDATE projects SET published_at = NULL WHERE id = $1`, [pid])).rejects.toThrow(/stays published/);
    });
  });

  it('has no retired IDs before publication', async () => {
    const p = await project();
    await createSys(p, 'a');
    await del(p, 'SYS-0001');
    expect((await admin.get(`${base(p)}/artifacts/retired`).expect(200)).body.keys).toEqual([]);
  });
});
