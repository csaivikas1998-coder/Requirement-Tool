import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, setupProject, type TestApp } from './helpers';

/**
 * Item IDs are a prefix per item type plus a counter per project. Every project
 * starts at 0001, and a number once given is never reused or renumbered.
 */
let t: TestApp;
let admin: Api;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'numbering-admin');
});
afterAll(() => t.close());

async function createSys(project: string, title: string): Promise<string> {
  const r = await admin.post(`/api/v1/projects/${project}/artifacts`, { itemType: 'SystemReq', title }).expect(201);
  return r.body.key;
}

async function nextKey(project: string, itemType: string): Promise<string | undefined> {
  const r = await admin.get(`/api/v1/projects/${project}/item-types`).expect(200);
  return (r.body as { key: string; nextKey?: string }[]).find((x) => x.key === itemType)?.nextKey;
}

describe('item numbering', () => {
  it('numbers each project from 0001, independently of other projects', async () => {
    const trial = await setupProject(t, admin);
    expect(await createSys(trial, 'Trial requirement')).toBe('SYS-0001');
    expect(await createSys(trial, 'Second trial requirement')).toBe('SYS-0002');

    // A project created afterwards, with the same SYS prefix, still starts at 0001.
    const aeb = await setupProject(t, admin);
    expect(await nextKey(aeb, 'SystemReq')).toBe('SYS-0001');
    expect(await createSys(aeb, 'Detect vehicles ahead')).toBe('SYS-0001');
    expect(await createSys(trial, 'Third trial requirement')).toBe('SYS-0003');
    expect(await createSys(aeb, 'Collision warning')).toBe('SYS-0002');
    expect(await nextKey(aeb, 'SystemReq')).toBe('SYS-0003');
    expect(await nextKey(trial, 'SystemReq')).toBe('SYS-0004');
  });

  it('keeps numbers after a delete: nothing is reused or renumbered', async () => {
    const p = await setupProject(t, admin);
    const first = await createSys(p, 'Created by mistake');
    const second = await createSys(p, 'Kept');
    expect([first, second]).toEqual(['SYS-0001', 'SYS-0002']);
    await admin.delete(`/api/v1/projects/${p}/artifacts/${first}`, { reason: 'created by mistake' }, 1).expect(200);
    expect(await nextKey(p, 'SystemReq')).toBe('SYS-0003');
    expect(await createSys(p, 'After the delete')).toBe('SYS-0003');
    const kept = await admin.get(`/api/v1/projects/${p}/artifacts/${second}`).expect(200);
    expect(kept.body.title).toBe('Kept');
  });
});
