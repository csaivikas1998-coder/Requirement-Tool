import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, setupProject, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let P: string;
const base = () => `/api/v1/projects/${P}`;

async function mk(itemType: string, title: string, attributes?: Record<string, unknown>): Promise<string> {
  return (await admin.post(`${base()}/artifacts`, { itemType, title, attributes }).expect(201)).body.key;
}
async function link(type: string, source: string, target: string): Promise<string> {
  return (await admin.post(`${base()}/links`, { linkType: type, sourceKey: source, targetKey: target }).expect(201)).body.id;
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'trc-admin');
  P = await setupProject(t, admin);
});
afterAll(() => t.close());

describe('N-hop impact analysis (section 4.4)', () => {
  // STK1 <- SYS1 <- SW1 <- TC1
  //              <- SW2
  //        SYS1 <- SYS2 (derives) <- SW3 <- TC2
  let stk1: string, sys1: string, sys2: string, sw1: string, sw2: string, sw3: string, tc1: string, tc2: string;

  beforeAll(async () => {
    stk1 = await mk('StakeholderReq', 'Stop safely');
    sys1 = await mk('SystemReq', 'Brake');
    sys2 = await mk('SystemReq', 'ABS');
    sw1 = await mk('SoftwareReq', 'Brake ctrl');
    sw2 = await mk('SoftwareReq', 'Brake diag');
    sw3 = await mk('SoftwareReq', 'ABS ctrl');
    tc1 = await mk('TestCase', 'Brake test');
    tc2 = await mk('TestCase', 'ABS test');
    await link('derives_from', sys1, stk1);
    await link('satisfies', sw1, sys1);
    await link('satisfies', sw2, sys1);
    await link('derives_from', sys2, sys1);
    await link('satisfies', sw3, sys2);
    await link('verifies', tc1, sw1);
    await link('verifies', tc2, sw3);
  });

  it('walks downstream across several hops with the smallest depth and path', async () => {
    const r = await admin.get(`${base()}/artifacts/${stk1}/impact?direction=downstream&depth=10`).expect(200);
    const byKey = Object.fromEntries(r.body.nodes.map((n: { artifact: { key: string }; depth: number; path: string[] }) => [n.artifact.key, n]));
    expect(Object.keys(byKey).sort()).toEqual([sys1, sys2, sw1, sw2, sw3, tc1, tc2].sort());
    expect(byKey[sys1].depth).toBe(1);
    expect(byKey[sw3].depth).toBe(3);
    expect(byKey[tc2].depth).toBe(4);
    expect(byKey[tc2].path).toEqual([stk1, sys1, sys2, sw3, tc2]);
    expect(byKey[tc2].via).toMatchObject({ linkType: 'verifies', sourceKey: tc2, targetKey: sw3 });
    expect(r.body.cycles).toEqual([]);
    expect(r.body.truncated).toBe(false);
  });

  it('respects the depth limit and link type filter', async () => {
    const d2 = await admin.get(`${base()}/artifacts/${stk1}/impact?direction=downstream&depth=2`).expect(200);
    expect(d2.body.nodes.map((n: { artifact: { key: string } }) => n.artifact.key).sort()).toEqual([sys1, sys2, sw1, sw2].sort());
    const typed = await admin.get(`${base()}/artifacts/${sys1}/impact?direction=downstream&linkTypes=satisfies`).expect(200);
    expect(typed.body.nodes.map((n: { artifact: { key: string } }) => n.artifact.key).sort()).toEqual([sw1, sw2].sort());
    await admin.get(`${base()}/artifacts/${sys1}/impact?depth=0`).expect(400);
    await admin.get(`${base()}/artifacts/${sys1}/impact?depth=21`).expect(400);
  });

  it('walks upstream and both ways', async () => {
    const up = await admin.get(`${base()}/artifacts/${tc2}/impact?direction=upstream`).expect(200);
    expect(up.body.nodes.map((n: { artifact: { key: string } }) => n.artifact.key)).toEqual([sw3, sys2, sys1, stk1]);
    const both = await admin.get(`${base()}/artifacts/${sys2}/impact?direction=both`).expect(200);
    const d = both.body.nodes.filter((n: { direction: string }) => n.direction === 'downstream').map((n: { artifact: { key: string } }) => n.artifact.key);
    const u = both.body.nodes.filter((n: { direction: string }) => n.direction === 'upstream').map((n: { artifact: { key: string } }) => n.artifact.key);
    expect(d.sort()).toEqual([sw3, tc2].sort());
    expect(u.sort()).toEqual([sys1, stk1].sort());
  });

  it('terminates on cycles and reports them', async () => {
    const a = await mk('SystemReq', 'Cycle A');
    const b = await mk('SystemReq', 'Cycle B');
    const c = await mk('SystemReq', 'Cycle C');
    await link('derives_from', b, a);
    await link('derives_from', c, b);
    await link('derives_from', a, c); // closes the loop
    const r = await admin.get(`${base()}/artifacts/${a}/impact?direction=downstream&depth=20`).expect(200);
    expect(r.body.nodes.map((n: { artifact: { key: string } }) => n.artifact.key).sort()).toEqual([b, c].sort());
    expect(r.body.cycles).toEqual([{ direction: 'downstream', path: [a, b, c, a] }]);
    const both = await admin.get(`${base()}/artifacts/${b}/impact?direction=both&depth=20`).expect(200);
    expect(both.body.cycles).toHaveLength(2);
  });

  it('handles a dense graph without blowing up', async () => {
    // Complete bipartite layers create many paths; the walk caps them and says so.
    const layers: string[][] = [];
    for (let l = 0; l < 4; l++) {
      const layer: string[] = [];
      for (let i = 0; i < 6; i++) layer.push(await mk('SystemReq', `Dense ${l}.${i}`));
      layers.push(layer);
    }
    for (let l = 1; l < layers.length; l++) for (const s of layers[l]!) for (const tg of layers[l - 1]!) await link('derives_from', s, tg);
    const r = await admin.get(`${base()}/artifacts/${layers[0]![0]}/impact?direction=downstream&depth=20`).expect(200);
    expect(r.body.nodes).toHaveLength(18);
    expect(r.body.nodes.filter((n: { depth: number }) => n.depth === 3)).toHaveLength(6);
  });
});

describe('traceability coverage and matrix', () => {
  let Q: string;
  const qb = () => `/api/v1/projects/${Q}`;
  const mkq = async (itemType: string, title: string, attributes?: Record<string, unknown>) =>
    (await admin.post(`${qb()}/artifacts`, { itemType, title, attributes }).expect(201)).body.key as string;
  const lq = async (type: string, s: string, tg: string) => (await admin.post(`${qb()}/links`, { linkType: type, sourceKey: s, targetKey: tg }).expect(201)).body.id as string;

  let stkA: string, stkB: string, sysA: string, sysB: string, sysOrphan: string, swA: string, swB: string, tcPass: string, tcFail: string, tcNew: string;

  beforeAll(async () => {
    Q = await setupProject(t, admin);
    stkA = await mkq('StakeholderReq', 'Covered stakeholder need');
    stkB = await mkq('StakeholderReq', 'Uncovered stakeholder need');
    sysA = await mkq('SystemReq', 'Sys A');
    sysB = await mkq('SystemReq', 'Sys B');
    sysOrphan = await mkq('SystemReq', 'Sys orphan');
    swA = await mkq('SoftwareReq', 'SW A');
    swB = await mkq('SoftwareReq', 'SW B');
    tcPass = await mkq('TestCase', 'Passing test', { result: 'Pass' });
    tcFail = await mkq('TestCase', 'Failing test', { result: 'Fail' });
    tcNew = await mkq('TestCase', 'Not run test');
    await lq('derives_from', sysA, stkA);
    await lq('derives_from', sysB, stkA);
    await lq('satisfies', swA, sysA);
    await lq('satisfies', swB, sysB);
    await lq('verifies', tcPass, swA);
    await lq('verifies', tcFail, swB);
    await lq('verifies', tcNew, swB);
  });

  it('reports covered, uncovered and orphan items per level with verification roll-ups', async () => {
    const r = await admin.get(`${qb()}/traceability/coverage`).expect(200);
    expect(r.body.chain).toEqual(['StakeholderReq', 'SystemReq', 'SoftwareReq', 'TestCase']);
    expect(r.body.resultAttributeDefined).toBe(true);
    const [stk, sys, sw, tc] = r.body.levels;
    const item = (lvl: { items: { artifact: { key: string } }[] }, key: string) => lvl.items.find((i) => i.artifact.key === key) as Record<string, unknown>;
    expect(item(stk, stkA)).toMatchObject({ covered: true, orphan: null, verification: 'Fail' });
    expect(item(stk, stkB)).toMatchObject({ covered: false, orphan: null, verification: 'No tests' });
    expect(item(sys, sysA)).toMatchObject({ covered: true, orphan: false, verification: 'Pass' });
    expect(item(sys, sysB)).toMatchObject({ covered: true, orphan: false, verification: 'Fail' });
    expect(item(sys, sysOrphan)).toMatchObject({ covered: false, orphan: true, verification: 'No tests' });
    expect(item(sw, swB)).toMatchObject({ verification: 'Fail' });
    expect(item(tc, tcNew)).toMatchObject({ covered: null, orphan: false, verification: 'Not Run' });
    expect(stk.totals).toMatchObject({ items: 2, covered: 1, uncovered: 1, orphans: 0 });
    expect(sys.totals).toMatchObject({ items: 3, covered: 2, uncovered: 1, orphans: 1, pass: 1, fail: 1, noTests: 1 });
  });

  it('roll-ups change when results change, and show suspect links', async () => {
    const cur = await admin.get(`${qb()}/artifacts/${tcFail}`).expect(200);
    await admin.patch(`${qb()}/artifacts/${tcFail}`, { attributes: { result: 'Pass' } }, cur.body.versionNumber).expect(200);
    const sysCur = await admin.get(`${qb()}/artifacts/${sysB}`).expect(200);
    await admin.patch(`${qb()}/artifacts/${sysB}`, { title: 'Sys B (changed)' }, sysCur.body.versionNumber).expect(200);
    const r = await admin.get(`${qb()}/traceability/coverage`).expect(200);
    const sys = r.body.levels[1];
    const b = sys.items.find((i: { artifact: { key: string } }) => i.artifact.key === sysB);
    expect(b.verification).toBe('Not Run'); // tcFail now passes; tcNew still not run
    expect(b.upstream[0]).toMatchObject({ key: stkA, isSuspect: true });
    expect(b.downstream[0]).toMatchObject({ key: swB, isSuspect: true });
    expect(sys.totals.suspectLinks).toBe(2);
  });

  it('accepts a custom chain and rejects unknown types', async () => {
    const r = await admin.get(`${qb()}/traceability/coverage?chain=SystemReq,TestCase`).expect(200);
    expect(r.body.levels).toHaveLength(2);
    expect(r.body.levels[0].items.every((i: { covered: boolean }) => i.covered === false)).toBe(true); // no direct SYS<->TC links
    await admin.get(`${qb()}/traceability/coverage?chain=SystemReq,Nope`).expect(422);
    await admin.get(`${qb()}/traceability/coverage?chain=SystemReq`).expect(400);
  });

  it('builds a rows x columns matrix with suspect cells', async () => {
    const r = await admin.get(`${qb()}/traceability/matrix?rows=SystemReq&cols=SoftwareReq`).expect(200);
    expect(r.body.rows.map((x: { key: string }) => x.key)).toEqual([sysA, sysB, sysOrphan]);
    expect(r.body.cols.map((x: { key: string }) => x.key)).toEqual([swA, swB]);
    expect(r.body.cells).toEqual([
      { rowKey: sysA, colKey: swA, links: [expect.objectContaining({ linkType: 'satisfies', direction: 'col→row', isSuspect: false })] },
      { rowKey: sysB, colKey: swB, links: [expect.objectContaining({ linkType: 'satisfies', direction: 'col→row', isSuspect: true })] },
    ]);
    expect(r.body.totals).toEqual({ rowsCovered: 2, colsCovered: 2, suspect: 1 });
  });

  it('projects created before Phase 2 are upgraded with default link types by the system user', async () => {
    // Simulate an old project: no link types. Restarting the app runs the upgrade.
    const R = await setupProject(t, admin);
    const { withSql } = await import('./helpers');
    await withSql(async (c) => {
      // Link types cannot be deleted, so build an "old" project directly.
      await c.query(
        `INSERT INTO projects (key, name, created_by) SELECT $1, 'Old project', created_by FROM projects WHERE key = $2`,
        [`${R}X`.slice(0, 16), R],
      );
      await c.query(
        `INSERT INTO project_members (project_id, user_id, role, granted_by) SELECT p.id, m.user_id, 'admin', m.user_id FROM projects p, project_members m JOIN projects q ON q.id = m.project_id AND q.key = $2 WHERE p.key = $1`,
        [`${R}X`.slice(0, 16), R],
      );
    });
    const old = `${R}X`.slice(0, 16);
    expect((await admin.get(`/api/v1/projects/${old}/link-types`).expect(200)).body).toEqual([]);
    const t2 = await createTestApp();
    try {
      const types = await admin.get(`/api/v1/projects/${old}/link-types`).expect(200);
      expect(types.body.map((x: { key: string }) => x.key).sort()).toEqual(['derives_from', 'implements', 'mitigates', 'satisfies', 'verifies']);
      const audit = await admin.get(`/api/v1/projects/${old}/audit?entityType=link_type`).expect(200);
      expect(audit.body.items).toHaveLength(5);
      expect(audit.body.items[0].actor.username).toBe('system');
    } finally {
      await t2.close();
    }
  });
});
