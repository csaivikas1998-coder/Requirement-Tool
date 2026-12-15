import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, withSql, type TestApp } from './helpers';
import { WebhooksService } from '../src/integrations/webhooks.service';

let t: TestApp;
let admin: Api;
let author: Api;
let viewer: Api;
let P: string;
const base = () => `/api/v1/projects/${P}`;

async function mk(actor: Api, itemType: string, title: string): Promise<string> {
  const r = await actor.post(`${base()}/artifacts`, { itemType, title, content: doc(`${title} text`) }).expect(201);
  return r.body.key;
}
async function link(source: string, target: string, linkType = 'verifies') {
  await author.post(`${base()}/links`, { sourceKey: source, targetKey: target, linkType }).expect(201);
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'p4-admin');
  author = await Api.as(t, 'p4-author');
  viewer = await Api.as(t, 'p4-viewer');
  P = await setupProject(t, admin);
  await admin.put(`${base()}/members/p4-author`, { role: 'author' }).expect(200);
  await admin.put(`${base()}/members/p4-viewer`, { role: 'viewer' }).expect(200);
});
afterAll(() => t.close());

describe('test runs (V&V)', () => {
  let stk: string, sys: string, sw: string, tc1: string, tc2: string;

  beforeAll(async () => {
    stk = await mk(author, 'StakeholderReq', 'Stop safely');
    sys = await mk(author, 'SystemReq', 'Brake within 2 s');
    sw = await mk(author, 'SoftwareReq', 'Brake command in 50 ms');
    tc1 = await mk(author, 'TestCase', 'Brake latency test');
    tc2 = await mk(author, 'TestCase', 'Brake distance test');
    await link(sys, stk, 'satisfies');
    await link(sw, sys, 'satisfies');
    await link(tc1, sw);
    await link(tc2, sw);
  });

  it('creates a numbered run with a planned scope; nothing executed is Not Run', async () => {
    const r = await author.post(`${base()}/test-runs`, { name: 'Sprint 1', testCases: [tc1, tc2] }).expect(201);
    expect(r.body.number).toBe(1);
    expect(r.body.totals).toMatchObject({ total: 2, notRun: 2, pass: 0 });
    expect(r.body.cases.map((c: { planned: boolean }) => c.planned)).toEqual([true, true]);
  });

  it('records results pinned to the executed version and rolls them up in coverage', async () => {
    await author.post(`${base()}/test-runs/1/results`, { results: [{ testCase: tc1, result: 'Pass' }, { testCase: tc2, result: 'Fail', notes: 'stopped at 41 m' }] }).expect(200);
    const run = (await author.get(`${base()}/test-runs/1`).expect(200)).body;
    expect(run.totals).toMatchObject({ pass: 1, fail: 1 });
    const c2 = run.cases.find((c: { testCase: { key: string } }) => c.testCase.key === tc2);
    expect(c2.latest).toMatchObject({ result: 'Fail', notes: 'stopped at 41 m', testedVersionNumber: 1 });
    const cov = (await author.get(`${base()}/traceability/coverage`).expect(200)).body;
    const swItem = cov.levels[2].items.find((i: { artifact: { key: string } }) => i.artifact.key === sw);
    expect(swItem.verification).toBe('Fail');
    const stkItem = cov.levels[0].items.find((i: { artifact: { key: string } }) => i.artifact.key === stk);
    expect(stkItem.verification).toBe('Fail');
  });

  it('a re-run appends a newer result; the latest wins and history is kept', async () => {
    await author.post(`${base()}/test-runs/1/results`, { results: [{ testCase: tc2, result: 'Pass' }] }).expect(200);
    const run = (await author.get(`${base()}/test-runs/1`).expect(200)).body;
    const c2 = run.cases.find((c: { testCase: { key: string } }) => c.testCase.key === tc2);
    expect(c2.latest.result).toBe('Pass');
    expect(c2.history.map((h: { result: string }) => h.result)).toEqual(['Pass', 'Fail']);
    const v = (await author.get(`${base()}/artifacts/${sw}/verification`).expect(200)).body;
    expect(v.rollup).toBe('Pass');
    expect(v.linkedTests).toHaveLength(2);
  });

  it('flags a result as stale once the test case changes', async () => {
    const a = (await author.get(`${base()}/artifacts/${tc1}`).expect(200)).body;
    await author.patch(`${base()}/artifacts/${tc1}`, { title: 'Brake latency test (updated)' }, a.versionNumber).expect(200);
    const run = (await author.get(`${base()}/test-runs/1`).expect(200)).body;
    expect(run.cases.find((c: { testCase: { key: string } }) => c.testCase.key === tc1).stale).toBe(true);
  });

  it('results are append-only in the database, and a closed run refuses new ones', async () => {
    await withSql(async (c) => {
      await expect(c.query(`UPDATE test_results SET result = 'Pass'`)).rejects.toThrow(/append-only/);
      await expect(c.query(`DELETE FROM test_results`)).rejects.toThrow(/append-only/);
    });
    await author.post(`${base()}/test-runs/1/close`, {}).expect(200);
    const r = await author.post(`${base()}/test-runs/1/results`, { results: [{ testCase: tc1, result: 'Fail' }] });
    expect(r.status).toBe(409);
    await withSql(async (c) => {
      await expect(c.query(`UPDATE test_runs SET status = 'open', closed_at = NULL WHERE project_id = (SELECT id FROM projects WHERE key = $1)`, [P])).rejects.toThrow(/closed/);
    });
  });

  it('viewers cannot run tests', async () => {
    await viewer.post(`${base()}/test-runs`, { name: 'nope' }).expect(403);
  });

  it('imports a JUnit report: IDs in names, classnames or properties; unknown tests reported', async () => {
    const xml = `<?xml version="1.0"?>
<testsuites>
  <testsuite name="brakes">
    <testcase classname="brakes.Latency" name="${tc1} latency under load" time="0.25"/>
    <testcase classname="brakes.Distance" name="distance dry road" time="1.5">
      <properties><property name="rm.key" value="${tc2}"/></properties>
      <failure message="41.2 m &gt; 40 m">assert failed</failure>
    </testcase>
    <testcase classname="brakes.Distance" name="${tc2} distance wet road" time="1"/>
    <testcase classname="misc" name="no id here"/>
    <testcase classname="misc" name="TC-9999 not in project"><skipped/></testcase>
  </testsuite>
</testsuites>`;
    const r = await t.http
      .post(`${base()}/test-runs/import/junit?name=CI%20build%2042&close=true&provider=github&commitSha=abc123`)
      .set('Authorization', `Bearer ${author.bearer}`)
      .set('Content-Type', 'application/xml')
      .send(xml)
      .expect(200);
    expect(r.body.run).toMatchObject({ source: 'ci', status: 'closed', name: 'CI build 42', ci: { provider: 'github', commitSha: 'abc123' } });
    expect(r.body.recorded).toEqual(
      expect.arrayContaining([
        { testCase: tc1, result: 'Pass', tests: 1 },
        { testCase: tc2, result: 'Fail', tests: 2 },
      ]),
    );
    expect(r.body.unmatched.map((u: { name: string }) => u.name).sort()).toEqual(['TC-9999 not in project', 'no id here']);
  });

  it('rejects something that is not JUnit', async () => {
    const r = await t.http.post(`${base()}/test-runs/import/junit`).set('Authorization', `Bearer ${author.bearer}`).set('Content-Type', 'application/xml').send('<html/>');
    expect(r.status).toBe(400);
  });
});

describe('API tokens', () => {
  let token: string;
  let tokenId: string;

  it('only admins manage tokens; the secret is shown once and only its hash is stored', async () => {
    await author.post(`${base()}/api-tokens`, { name: 'CI' }).expect(403);
    const r = await admin.post(`${base()}/api-tokens`, { name: 'GitHub Actions', role: 'author' }).expect(201);
    token = r.body.token;
    tokenId = r.body.id;
    expect(token).toMatch(/^rmpat_/);
    const list = (await admin.get(`${base()}/api-tokens`).expect(200)).body;
    expect(list[0]).not.toHaveProperty('token');
    await withSql(async (c) => {
      const rows = await c.query(`SELECT token_hash FROM api_tokens WHERE id = $1`, [tokenId]);
      expect(rows.rows[0].token_hash).not.toContain(token);
    });
  });

  it('a token acts as its own member of the one project, and appears in the audit log', async () => {
    const r = await t.http.post(`${base()}/test-runs`).set('Authorization', `Bearer ${token}`).send({ name: 'From CI' }).expect(201);
    expect(r.body.createdBy.username).toMatch(/^token:/);
    // Not a member of any other project.
    const other = await setupProject(t, admin);
    await t.http.get(`/api/v1/projects/${other}`).set('Authorization', `Bearer ${token}`).expect(404);
    // Tokens are not listed as people on the Members page.
    const members = (await admin.get(`${base()}/members`).expect(200)).body;
    expect(members.some((m: { user: { username: string } }) => m.user.username.startsWith('token:'))).toBe(false);
  });

  it('a revoked token stops working', async () => {
    await admin.post(`${base()}/api-tokens/${tokenId}/revoke`, { reason: 'rotated' }).expect(200);
    await t.http.get(`${base()}/test-runs`).set('Authorization', `Bearer ${token}`).expect(401);
    await t.http.get(`${base()}/test-runs`).set('Authorization', `Bearer rmpat_garbage`).expect(401);
  });
});

describe('webhooks (audit log as outbox)', () => {
  let server: Server;
  let url: string;
  const received: { headers: IncomingMessage['headers']; body: string }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.writeHead(req.url === '/fail' ? 500 : 204).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address() as { port: number };
    url = `http://127.0.0.1:${addr.port}/hook`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('delivers only new, matching, committed events, signed with HMAC-SHA256', async () => {
    const created = await admin.post(`${base()}/webhooks`, { url, events: ['artifact.*'], secret: 'a-very-secret-signing-key' }).expect(201);
    expect(created.body.secret).toBe('a-very-secret-signing-key');
    const key = await mk(author, 'SystemReq', 'Webhook me');
    await author.post(`${base()}/test-runs`, { name: 'not an artifact event' }).expect(201);
    const hooks = t.app.get(WebhooksService);
    const n = await hooks.deliverPending();
    expect(n).toBe(1);
    const got = received.at(-1)!;
    const payload = JSON.parse(got.body);
    expect(payload).toMatchObject({ event: 'artifact.created', project: P, entity: { type: 'artifact', id: key } });
    expect(payload.entity.uri).toContain(`/artifacts/${key}`);
    const expected = `sha256=${createHmac('sha256', 'a-very-secret-signing-key').update(got.body).digest('hex')}`;
    expect(got.headers['x-rm-signature-256']).toBe(expected);
    // Nothing left to send: the cursor moved.
    expect(await hooks.deliverPending()).toBe(0);
    const list = (await admin.get(`${base()}/webhooks`).expect(200)).body;
    expect(list[0].lastDelivery).toMatchObject({ ok: true, event: 'artifact.created' });
  });

  it('records failed deliveries with the status code', async () => {
    const created = await admin.post(`${base()}/webhooks`, { url: url.replace('/hook', '/fail'), events: ['*'] }).expect(201);
    await mk(author, 'SystemReq', 'Will fail');
    await t.app.get(WebhooksService).deliverPending();
    const d = (await admin.get(`${base()}/webhooks/${created.body.id}/deliveries`).expect(200)).body;
    expect(d[0]).toMatchObject({ ok: false, statusCode: 500, attempts: 3 });
    await admin.delete(`${base()}/webhooks/${created.body.id}`, { reason: 'test' }).expect(200);
  });

  it('ping sends a test call', async () => {
    const list = (await admin.get(`${base()}/webhooks`).expect(200)).body;
    const r = await admin.post(`${base()}/webhooks/${list[0].id}/ping`).expect(200);
    expect(r.body).toMatchObject({ ok: true, event: 'ping' });
  });
});

describe('Git integration and external references', () => {
  let key: string;
  let secret: string;

  beforeAll(async () => {
    key = await mk(author, 'SoftwareReq', 'Debounce the brake pedal');
    const g = await admin.put(`${base()}/git-integration`, { repoUrl: 'https://github.com/acme/brakes' }).expect(200);
    secret = g.body.secret;
    expect(g.body.hookPath).toBe(`/api/v1/hooks/git/${P}`);
  });

  const push = (body: object, sig?: string) => {
    const raw = JSON.stringify(body);
    return t.http
      .post(`/api/v1/hooks/git/${P}`)
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'push')
      .set('X-Hub-Signature-256', sig ?? `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`)
      .send(raw);
  };

  it('rejects a push with a bad signature', async () => {
    await push({ commits: [] }, 'sha256=deadbeef').expect(401);
  });

  it('links commits that mention an item ID, once, and reports unknown IDs', async () => {
    const body = {
      repository: { html_url: 'https://github.com/acme/brakes' },
      commits: [
        { id: 'a1b2c3d4e5', message: `Debounce pedal input (${key})\n\nAlso touches SW-9999`, url: 'https://github.com/acme/brakes/commit/a1b2c3d4e5' },
        { id: 'ffff', message: 'unrelated' },
      ],
    };
    const r = await push(body).expect(200);
    expect(r.body).toMatchObject({ commits: 2, referenced: [{ artifactKey: key, kind: 'commit' }], unknownKeys: ['SW-9999'] });
    const again = await push(body).expect(200);
    expect(again.body.referenced).toEqual([]);
    const refs = (await viewer.get(`${base()}/external-refs?artifact=${key}`).expect(200)).body;
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ kind: 'commit', source: 'git', title: `Debounce pedal input (${key})`, ref: 'a1b2c3d4e5' });
  });

  it('accepts GitLab-style token auth and pull requests', async () => {
    const r = await t.http
      .post(`/api/v1/hooks/git/${P}`)
      .set('X-Gitlab-Token', secret)
      .set('X-Gitlab-Event', 'Merge Request Hook')
      .send({ object_kind: 'merge_request', object_attributes: { iid: 7, title: `Implement ${key}`, url: 'https://gitlab.com/acme/brakes/-/merge_requests/7' } })
      .expect(200);
    expect(r.body.referenced).toEqual([{ artifactKey: key, kind: 'pull_request', url: 'https://gitlab.com/acme/brakes/-/merge_requests/7' }]);
  });

  it('authors can add and remove references by hand or from CI', async () => {
    const r = await author.post(`${base()}/external-refs`, { artifactKey: key, kind: 'build', url: 'https://ci.example.com/build/9', title: 'Build 9' }).expect(201);
    expect(r.body.source).toBe('manual');
    await viewer.post(`${base()}/external-refs`, { artifactKey: key, kind: 'build', url: 'https://ci.example.com/build/10' }).expect(403);
    await author.delete(`${base()}/external-refs/${r.body.id}`, { reason: 'wrong build' }).expect(200);
    const refs = (await author.get(`${base()}/external-refs?artifact=${key}`).expect(200)).body;
    expect(refs.map((x: { kind: string }) => x.kind).sort()).toEqual(['commit', 'pull_request']);
  });
});

describe('OSLC RM provider', () => {
  it('exposes root services, a catalog, a provider and requirement resources', async () => {
    const root = await t.http.get('/oslc/rootservices').expect(200);
    expect(root.text).toContain('oslc_rm:rmServiceProviders');
    const cat = await admin.get('/oslc/catalog').expect(200);
    expect(cat.headers['content-type']).toContain('application/rdf+xml');
    expect(cat.text).toContain(`/oslc/projects/${P}/provider`);
    const prov = await admin.get(`/oslc/projects/${P}/provider`).expect(200);
    expect(prov.text).toContain('oslc:queryBase');
  });

  it('serves a requirement as RDF/XML and JSON-LD, with standard link predicates and a version URI', async () => {
    const list = (await admin.get(`${base()}/artifacts?itemType=SoftwareReq&q=50%20ms`).expect(200)).body;
    const sw = list.items[0].key;
    const xml = await admin.get(`/oslc/projects/${P}/requirements/${sw}`).expect(200);
    expect(xml.text).toContain('<oslc_rm:Requirement');
    expect(xml.text).toContain(`<dcterms:identifier>${sw}</dcterms:identifier>`);
    expect(xml.text).toContain('oslc_rm:validatedBy');
    expect(xml.text).toContain('oslc_rm:satisfies');
    const json = await admin.get(`/oslc/projects/${P}/requirements/${sw}`).set('Accept', 'application/ld+json').expect(200);
    const body = JSON.parse(json.text);
    expect(body['@type']).toBe('oslc_rm:Requirement');
    expect(body['dcterms:identifier']).toBe(sw);
    const v1 = await admin.get(`/oslc/projects/${P}/requirements/${sw}/versions/1`).expect(200);
    expect(v1.text).toContain('rm:versionOf');
    const q = await admin.get(`/oslc/projects/${P}/requirements?oslc.where=${encodeURIComponent(`dcterms:identifier="${sw}"`)}`).expect(200);
    expect(q.text).toContain(`/requirements/${sw}"`);
  });

  it('requires authentication for project data', async () => {
    await t.http.get(`/oslc/projects/${P}/provider`).expect(401);
  });
});
