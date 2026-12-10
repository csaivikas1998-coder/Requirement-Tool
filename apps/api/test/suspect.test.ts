import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, withSql, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let author: Api;
let P: string;
const base = () => `/api/v1/projects/${P}`;

async function mk(itemType: string, title: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await author.post(`${base()}/artifacts`, { itemType, title, content: doc(`${title} text`), ...extra }).expect(201);
  return r.body.key;
}
async function link(type: string, source: string, target: string): Promise<string> {
  return (await author.post(`${base()}/links`, { linkType: type, sourceKey: source, targetKey: target }).expect(201)).body.id;
}
async function edit(key: string, patch: Record<string, unknown>) {
  const cur = await author.get(`${base()}/artifacts/${key}`).expect(200);
  return author.patch(`${base()}/artifacts/${key}`, patch, cur.body.versionNumber).expect(200);
}
const getLink = async (id: string) => (await author.get(`${base()}/links/${id}`).expect(200)).body;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'sus-admin');
  author = await Api.as(t, 'sus-author');
  P = await setupProject(t, admin);
  await admin.put(`${base()}/members/sus-author`, { role: 'author' }).expect(200);
});
afterAll(() => t.close());

describe('suspect link propagation (section 4.1)', () => {
  let stk: string;
  let sys: string;
  let sw: string;
  let tc: string;
  let stkSys: string;
  let sysSw: string;
  let swTc: string;

  beforeAll(async () => {
    stk = await mk('StakeholderReq', 'Driver can stop');
    sys = await mk('SystemReq', 'Brake within 2 s');
    sw = await mk('SoftwareReq', 'Controller reacts in 50 ms');
    tc = await mk('TestCase', 'Measure stopping time');
    stkSys = await link('derives_from', sys, stk);
    sysSw = await link('satisfies', sw, sys);
    swTc = await link('verifies', tc, sw);
  });

  it('non-semantic edits (status, priority, non-semantic attributes) do not flag links', async () => {
    await edit(sys, { status: 'In Review' });
    await edit(sys, { priority: 'high' });
    await edit(stk, { attributes: { source: 'Workshop 3' } }); // `source` is not semantic
    await edit(tc, { attributes: { result: 'Pass' } }); // `result` is not semantic
    for (const id of [stkSys, sysSw, swTc]) expect((await getLink(id)).isSuspect).toBe(false);
    const audit = await admin.get(`${base()}/audit?entityType=link`).expect(200);
    expect(audit.body.items.filter((e: { action: string }) => e.action === 'link.suspect_flagged')).toHaveLength(0);
  });

  it('a semantic edit flags the incoming and outgoing links of the edited item, in the same transaction, with audit entries', async () => {
    const r = await edit(sys, { content: doc('Brake within 1.5 s.'), reason: 'tighter target' });
    expect(r.body.versionNumber).toBe(4);
    const up = await getLink(stkSys); // sys is the source
    const down = await getLink(sysSw); // sys is the target
    expect(up).toMatchObject({ isSuspect: true, sourceChanged: true, targetChanged: false, sourceTrackedVersion: 1, versionNumber: 2 });
    expect(down).toMatchObject({ isSuspect: true, sourceChanged: false, targetChanged: true, targetTrackedVersion: 1, versionNumber: 2 });
    expect(down.suspectSince).not.toBeNull();
    // Not transitive: the SW -> TC link is not touched until SW itself changes.
    expect((await getLink(swTc)).isSuspect).toBe(false);
    const audit = await admin.get(`${base()}/audit?entityType=link&entityId=${sysSw}`).expect(200);
    expect(audit.body.items[0]).toMatchObject({
      action: 'link.suspect_flagged',
      after: { isSuspect: true, changedEnd: 'target', changedArtifact: sys, changedToVersion: 4 },
    });
    // The artifact's own entry records that the change was semantic.
    const aa = await admin.get(`${base()}/audit?entityType=artifact&entityId=${sys}`).expect(200);
    expect(aa.body.items[0].after.semanticChange).toBe(true);
  });

  it('a second semantic edit does not flag again or write more audit entries', async () => {
    await edit(sys, { title: 'Brake within 1.5 seconds' });
    expect((await getLink(sysSw)).versionNumber).toBe(2);
    const audit = await admin.get(`${base()}/audit?entityType=link&entityId=${sysSw}`).expect(200);
    expect(audit.body.items.filter((e: { action: string }) => e.action === 'link.suspect_flagged')).toHaveLength(1);
  });

  it('clearing needs a rationale and the current link version, re-points at current versions, and is audited', async () => {
    await author.post(`${base()}/links/${sysSw}/clear-suspect`, {}, 2).expect(400);
    await author.post(`${base()}/links/${sysSw}/clear-suspect`, { rationale: '   ' }, 2).expect(400);
    await author.post(`${base()}/links/${sysSw}/clear-suspect`, { rationale: 'checked' }).expect(428);
    await author.post(`${base()}/links/${sysSw}/clear-suspect`, { rationale: 'checked' }, 1).expect(412);
    const r = await author.post(`${base()}/links/${sysSw}/clear-suspect`, { rationale: 'SW timing still meets 1.5 s' }, 2).expect(200);
    expect(r.body).toMatchObject({ isSuspect: false, suspectSince: null, targetTrackedVersion: 5, sourceTrackedVersion: 1, targetChanged: false, versionNumber: 3 });
    expect(r.headers.etag).toBe('"3"');
    const audit = await admin.get(`${base()}/audit?entityType=link&entityId=${sysSw}`).expect(200);
    expect(audit.body.items[0]).toMatchObject({
      action: 'link.suspect_cleared',
      reason: 'SW timing still meets 1.5 s',
      before: { isSuspect: true, targetVersion: 1 },
      after: { isSuspect: false, targetVersion: 5 },
    });
    await author.post(`${base()}/links/${sysSw}/clear-suspect`, { rationale: 'again' }, 3).expect(409); // not suspect
  });

  it('after clearing, the next semantic change flags the link again', async () => {
    await edit(sys, { content: doc('Brake within 1.4 s.') });
    expect((await getLink(sysSw)).isSuspect).toBe(true);
  });

  it('flags stay until cleared, even if the text is changed back', async () => {
    const a = await mk('SystemReq', 'Revertable');
    const b = await mk('SoftwareReq', 'Depends on revertable');
    const id = await link('satisfies', b, a);
    await edit(a, { title: 'Revertable (changed)' });
    await edit(a, { title: 'Revertable' });
    expect((await getLink(id)).isSuspect).toBe(true);
  });

  it('link types can turn off flagging per direction', async () => {
    await admin.post(`${base()}/link-types`, { key: 'traces_to', name: 'traces to', reverseName: 'traced from', suspectOnSourceChange: false }).expect(201);
    const a = await mk('SystemReq', 'Upstream A');
    const b = await mk('SoftwareReq', 'Downstream B');
    const id = await link('traces_to', b, a);
    await edit(b, { title: 'Downstream B changed' }); // source change: switched off
    expect((await getLink(id)).isSuspect).toBe(false);
    await edit(a, { title: 'Upstream A changed' }); // target change: on
    expect((await getLink(id)).isSuspect).toBe(true);
  });

  it('a rejected edit flags nothing', async () => {
    const a = await mk('SystemReq', 'Rejected edit');
    const b = await mk('SoftwareReq', 'Watcher');
    const id = await link('satisfies', b, a);
    await author.patch(`${base()}/artifacts/${a}`, { title: 'x', attributes: { nope: 1 } }, 1).expect(422);
    await author.patch(`${base()}/artifacts/${a}`, { title: 'stale' }, 99).expect(412);
    expect((await getLink(id)).isSuspect).toBe(false);
  });

  it('the database refuses to clear a suspect flag without re-pointing at current versions', async () => {
    await withSql(async (c) => {
      await expect(
        c.query(`UPDATE links SET is_suspect = false, suspect_since = NULL, version_number = version_number + 1 WHERE id = $1`, [sysSw]),
      ).rejects.toThrow(/current versions/);
    });
  });

  it('suspect links are listed for the review queue', async () => {
    const r = await author.get(`${base()}/links?suspect=true`).expect(200);
    expect(r.body.map((l: { id: string }) => l.id)).toEqual(expect.arrayContaining([stkSys, sysSw]));
    expect(r.body.every((l: { isSuspect: boolean }) => l.isSuspect)).toBe(true);
  });

  it('concurrent edits and clears never lose a flag', async () => {
    const a = await mk('SystemReq', 'Race upstream');
    const b = await mk('SoftwareReq', 'Race downstream');
    const id = await link('satisfies', b, a);
    await edit(a, { title: 'Race upstream v2' });
    const l = await getLink(id);
    // Clear and edit at the same time. Whatever the order, the end state is consistent:
    // either the clear saw v2 and the edit to v3 flagged it again, or the clear lost the race.
    const [clear] = await Promise.all([
      author.post(`${base()}/links/${id}/clear-suspect`, { rationale: 'race' }, l.versionNumber),
      author.patch(`${base()}/artifacts/${a}`, { title: 'Race upstream v3' }, 2),
    ]);
    const end = await getLink(id);
    const cur = await author.get(`${base()}/artifacts/${a}`).expect(200);
    if (end.targetTrackedVersion !== cur.body.versionNumber) expect(end.isSuspect).toBe(true);
    expect([200, 409, 412]).toContain(clear.status);
  });
});
