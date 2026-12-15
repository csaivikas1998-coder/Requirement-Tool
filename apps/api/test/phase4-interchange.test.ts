import ExcelJS from 'exceljs';
import { unzipSync, strFromU8 } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { Api, createTestApp, doc, setupProject, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;
let author: Api;
let P: string;
const base = () => `/api/v1/projects/${P}`;

/** Collect a binary response body as a Buffer. */
function binary(res: IncomingMessage, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

async function download(path: string): Promise<Buffer> {
  const r = await author.get(path).buffer(true).parse(binary as never).expect(200);
  return r.body as Buffer;
}

function upload(who: Api, query: string, file: Buffer | string, fileName?: string) {
  const r = t.http.post(`${base()}/import?${query}`).set('Authorization', `Bearer ${who.bearer}`).set('Content-Type', 'application/octet-stream');
  if (fileName) r.set('X-File-Name', fileName);
  return r.send(Buffer.isBuffer(file) ? file : Buffer.from(file, 'utf8'));
}

interface Row {
  nodeId: string;
  parentNodeId: string | null;
  outline: string;
  artifact: { key: string; title: string; itemType: string; status: string; versionNumber: number; applicability: string | null };
}

async function tree(docId: string): Promise<Row[]> {
  return (await author.get(`${base()}/documents/${docId}/tree`).expect(200)).body.rows;
}
const shape = (rows: Row[]) => rows.map((r) => `${r.outline} ${r.artifact.key} ${r.artifact.title}`);

/** Build a small document: a heading with two requirements, a second heading with a test. */
async function makeDoc(title: string, items: { title: string; itemType?: string; parent?: number; applicability?: string; priority?: string }[]) {
  const d = (await author.post(`${base()}/documents`, { title }).expect(201)).body;
  let v = d.versionNumber as number;
  const nodes: { nodeId: string; key: string }[] = [];
  for (const it of items) {
    const parentNodeId = it.parent === undefined ? null : nodes[it.parent]!.nodeId;
    const siblings = nodes.filter((_, i) => (items[i]!.parent === undefined ? null : nodes[items[i]!.parent!]!.nodeId) === parentNodeId);
    const r = await author
      .post(
        `${base()}/documents/${d.id}/nodes`,
        {
          placement: { parentNodeId, afterNodeId: siblings.at(-1)?.nodeId ?? null },
          create: { itemType: it.itemType ?? 'SystemReq', title: it.title, content: doc(`${it.title} body`), applicability: it.applicability, priority: it.priority },
        },
        v,
      )
      .expect(201);
    v = r.body.documentVersion;
    nodes.push({ nodeId: r.body.nodeId, key: r.body.artifactKey });
  }
  return { id: d.id as string, keys: nodes.map((n) => n.key) };
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'p4i-admin');
  author = await Api.as(t, 'p4i-author');
  P = await setupProject(t, admin);
  await admin.put(`${base()}/members/p4i-author`, { role: 'author' }).expect(200);
});
afterAll(() => t.close());

describe('ReqIF round trip', () => {
  let d: { id: string; keys: string[] };
  let reqif: string;

  beforeAll(async () => {
    d = await makeDoc('Braking spec', [
      { title: 'Braking', itemType: 'Heading' },
      { title: 'Brake within 2 s', parent: 0, priority: 'high' },
      { title: 'Brake light on braking', parent: 0 },
      { title: 'Tests', itemType: 'Heading' },
      { title: 'Brake latency test', itemType: 'TestCase', parent: 3 },
    ]);
    await author.post(`${base()}/links`, { sourceKey: d.keys[4], targetKey: d.keys[1], linkType: 'verifies' }).expect(201);
    reqif = (await download(`${base()}/documents/${d.id}/export?format=reqif`)).toString('utf8');
  });

  it('exports ReqIF 1.2 with every item, the hierarchy and the links, byte-identical each time', async () => {
    expect(reqif).toContain('http://www.omg.org/spec/ReqIF/20110401/reqif.xsd');
    for (const k of d.keys) expect(reqif).toContain(k);
    expect(reqif).toContain('<SPEC-RELATION ');
    expect(reqif).toContain('<SPEC-HIERARCHY ');
    const again = (await download(`${base()}/documents/${d.id}/export?format=reqif`)).toString('utf8');
    expect(again).toBe(reqif);
  });

  it('re-importing the unchanged file changes nothing', async () => {
    const before = shape(await tree(d.id));
    const r = await upload(author, `documentId=${d.id}`, reqif, 'spec.reqif').expect(200);
    expect(r.body.errors).toEqual([]);
    expect(r.body.totals).toMatchObject({ created: 0, updated: 0, unchanged: 5 });
    expect(shape(await tree(d.id))).toEqual(before);
  });

  it('an edited file updates the item in place: same ID, same place, links kept, no duplicates', async () => {
    const edited = reqif.replace(/Brake within 2 s/g, 'Brake within 1.5 s');
    const dry = await upload(author, `documentId=${d.id}&dryRun=true`, edited).expect(200);
    expect(dry.body.totals).toMatchObject({ created: 0, updated: 1 });
    expect((await tree(d.id)).find((r) => r.artifact.key === d.keys[1])!.artifact.title).toBe('Brake within 2 s');

    const r = await upload(author, `documentId=${d.id}`, edited).expect(200);
    expect(r.body.totals).toMatchObject({ created: 0, updated: 1 });
    const rows = await tree(d.id);
    expect(rows).toHaveLength(5);
    const sys = rows.find((x) => x.artifact.key === d.keys[1])!;
    expect(sys.artifact.title).toBe('Brake within 1.5 s');
    expect(sys.outline).toBe('1.1');
    const links = (await author.get(`${base()}/artifacts/${d.keys[1]}/links`).expect(200)).body;
    expect(JSON.stringify(links)).toContain(d.keys[4]);
    const res = (await author.get(`${base()}/artifacts`).expect(200)).body;
    const all = (Array.isArray(res) ? res : res.items) as { title: string }[];
    expect(all.filter((a) => a.title.startsWith('Brake within'))).toHaveLength(1);
  });

  it('imports a file from another tool into a new document and keeps attributes it has no place for', async () => {
    const foreign = `<?xml version="1.0" encoding="UTF-8"?>
<REQ-IF xmlns="http://www.omg.org/spec/ReqIF/20110401/reqif.xsd">
  <THE-HEADER><REQ-IF-HEADER IDENTIFIER="h1"><TITLE>From elsewhere</TITLE></REQ-IF-HEADER></THE-HEADER>
  <CORE-CONTENT><REQ-IF-CONTENT>
    <DATATYPES>
      <DATATYPE-DEFINITION-STRING IDENTIFIER="dt-s" LONG-NAME="String" MAX-LENGTH="1000"/>
      <DATATYPE-DEFINITION-XHTML IDENTIFIER="dt-x" LONG-NAME="XHTML"/>
    </DATATYPES>
    <SPEC-TYPES>
      <SPEC-OBJECT-TYPE IDENTIFIER="t-req" LONG-NAME="Requirement">
        <SPEC-ATTRIBUTES>
          <ATTRIBUTE-DEFINITION-STRING IDENTIFIER="a-name" LONG-NAME="ReqIF.Name"><TYPE><DATATYPE-DEFINITION-STRING-REF>dt-s</DATATYPE-DEFINITION-STRING-REF></TYPE></ATTRIBUTE-DEFINITION-STRING>
          <ATTRIBUTE-DEFINITION-XHTML IDENTIFIER="a-text" LONG-NAME="ReqIF.Text"><TYPE><DATATYPE-DEFINITION-XHTML-REF>dt-x</DATATYPE-DEFINITION-XHTML-REF></TYPE></ATTRIBUTE-DEFINITION-XHTML>
          <ATTRIBUTE-DEFINITION-STRING IDENTIFIER="a-asil" LONG-NAME="ASIL"><TYPE><DATATYPE-DEFINITION-STRING-REF>dt-s</DATATYPE-DEFINITION-STRING-REF></TYPE></ATTRIBUTE-DEFINITION-STRING>
        </SPEC-ATTRIBUTES>
      </SPEC-OBJECT-TYPE>
      <SPECIFICATION-TYPE IDENTIFIER="t-spec" LONG-NAME="Spec"/>
    </SPEC-TYPES>
    <SPEC-OBJECTS>
      <SPEC-OBJECT IDENTIFIER="ext-1" LAST-CHANGE="2026-01-01T00:00:00Z">
        <TYPE><SPEC-OBJECT-TYPE-REF>t-req</SPEC-OBJECT-TYPE-REF></TYPE>
        <VALUES>
          <ATTRIBUTE-VALUE-STRING THE-VALUE="Detect pedestrians"><DEFINITION><ATTRIBUTE-DEFINITION-STRING-REF>a-name</ATTRIBUTE-DEFINITION-STRING-REF></DEFINITION></ATTRIBUTE-VALUE-STRING>
          <ATTRIBUTE-VALUE-XHTML><DEFINITION><ATTRIBUTE-DEFINITION-XHTML-REF>a-text</ATTRIBUTE-DEFINITION-XHTML-REF></DEFINITION><THE-VALUE><xhtml:div xmlns:xhtml="http://www.w3.org/1999/xhtml"><xhtml:p>At <xhtml:b>night</xhtml:b> too.</xhtml:p></xhtml:div></THE-VALUE></ATTRIBUTE-VALUE-XHTML>
          <ATTRIBUTE-VALUE-STRING THE-VALUE="ASIL-D"><DEFINITION><ATTRIBUTE-DEFINITION-STRING-REF>a-asil</ATTRIBUTE-DEFINITION-STRING-REF></DEFINITION></ATTRIBUTE-VALUE-STRING>
        </VALUES>
      </SPEC-OBJECT>
    </SPEC-OBJECTS>
    <SPECIFICATIONS>
      <SPECIFICATION IDENTIFIER="spec-1" LONG-NAME="Perception">
        <TYPE><SPECIFICATION-TYPE-REF>t-spec</SPECIFICATION-TYPE-REF></TYPE>
        <CHILDREN><SPEC-HIERARCHY IDENTIFIER="sh-1"><OBJECT><SPEC-OBJECT-REF>ext-1</SPEC-OBJECT-REF></OBJECT></SPEC-HIERARCHY></CHILDREN>
      </SPECIFICATION>
    </SPECIFICATIONS>
  </REQ-IF-CONTENT></CORE-CONTENT>
</REQ-IF>`;
    const r = await upload(author, 'typeMap=' + encodeURIComponent('{"Requirement":"SystemReq"}'), foreign, 'perception.reqif').expect(200);
    expect(r.body.errors).toEqual([]);
    expect(r.body.document.created).toBe(true);
    expect(r.body.totals.created).toBe(1);
    expect(r.body.items[0].extension.join(' ')).toMatch(/ASIL/);
    const newDoc = r.body.document.id as string;
    const rows = await tree(newDoc);
    expect(rows.map((x) => x.artifact.title)).toEqual(['Detect pedestrians']);

    // Out again: the unknown attribute and the original identifier are still there.
    const out = (await download(`${base()}/documents/${newDoc}/export?format=reqif`)).toString('utf8');
    expect(out).toContain('ASIL-D');
    expect(out).toContain('IDENTIFIER="ext-1"');
    expect(out).toContain('night');

    // And the other tool's file again: matched by its identifier, nothing duplicated.
    const again = await upload(author, 'typeMap=' + encodeURIComponent('{"Requirement":"SystemReq"}'), foreign).expect(200);
    expect(again.body.totals).toMatchObject({ created: 0 });
    expect(again.body.document.id).toBe(newDoc);
  });

  it('ReqIFz (zipped) round trips too', async () => {
    const z = await download(`${base()}/documents/${d.id}/export?format=reqifz`);
    expect(Object.keys(unzipSync(new Uint8Array(z))).some((n) => n.endsWith('.reqif'))).toBe(true);
    const r = await upload(author, `documentId=${d.id}`, z, 'spec.reqifz').expect(200);
    expect(r.body.totals).toMatchObject({ created: 0, updated: 0 });
  });

  it('viewers cannot import', async () => {
    const viewer = await Api.as(t, 'p4i-viewer');
    await admin.put(`${base()}/members/p4i-viewer`, { role: 'viewer' }).expect(200);
    await upload(viewer, `documentId=${d.id}`, reqif).expect(403);
  });
});

describe('Excel round trip', () => {
  it('edits a title and adds a row; the ID column matches existing items', async () => {
    const d = await makeDoc('Excel spec', [
      { title: 'Power', itemType: 'Heading' },
      { title: 'Run on 12 V', parent: 0 },
      { title: 'Survive 16 V for 60 s', parent: 0 },
    ]);
    const file = await download(`${base()}/documents/${d.id}/export?format=xlsx`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file);
    const ws = wb.getWorksheet('Requirements')!;
    const header = (ws.getRow(1).values as unknown[]).map((v) => String(v ?? ''));
    const col = (name: string) => header.indexOf(name);
    expect(col('ID')).toBeGreaterThan(0);
    let rowOf12 = 0;
    ws.eachRow((row, n) => {
      if (row.getCell(col('Title')).value === 'Run on 12 V') rowOf12 = n;
    });
    ws.getRow(rowOf12).getCell(col('Title')).value = 'Run on 12 V and 24 V';
    const added = ws.addRow([]);
    added.getCell(col('Level')).value = 2;
    added.getCell(col('Type')).value = 'SystemReq';
    added.getCell(col('Title')).value = 'Reverse polarity protection';
    added.getCell(col('Text')).value = 'Survive -12 V.';
    const edited = Buffer.from(await wb.xlsx.writeBuffer());

    const r = await upload(author, `documentId=${d.id}`, edited, 'spec.xlsx').expect(200);
    expect(r.body.errors).toEqual([]);
    expect(r.body.totals).toMatchObject({ created: 1, updated: 1 });
    const rows = await tree(d.id);
    expect(rows.map((x) => x.artifact.title)).toEqual(['Power', 'Run on 12 V and 24 V', 'Survive 16 V for 60 s', 'Reverse polarity protection']);
    expect(rows[1]!.artifact.key).toBe(d.keys[1]);
    expect(rows[3]!.parentNodeId).toBe(rows[0]!.nodeId);
  });

  it('a file with an error changes nothing and answers 422 with the report', async () => {
    const d = await makeDoc('Excel errors', [{ title: 'Fine item' }]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await download(`${base()}/documents/${d.id}/export?format=xlsx`));
    const ws = wb.getWorksheet('Requirements')!;
    const header = (ws.getRow(1).values as unknown[]).map((v) => String(v ?? ''));
    const col = (name: string) => header.indexOf(name);
    ws.getRow(2).getCell(col('Title')).value = 'Fine item, edited';
    // The same ID twice: which row is the item? The import refuses to guess.
    const dup = ws.addRow([]);
    dup.getCell(col('ID')).value = d.keys[0];
    dup.getCell(col('Type')).value = 'SystemReq';
    dup.getCell(col('Title')).value = 'Copy of it';
    const r = await upload(author, `documentId=${d.id}`, Buffer.from(await wb.xlsx.writeBuffer()), 'x.xlsx').expect(422);
    expect(r.body.errors.join(' ')).toMatch(/more than once/);
    expect((await tree(d.id)).map((x) => x.artifact.title)).toEqual(['Fine item']);
  });
});

describe('Word round trip', () => {
  let d: { id: string; keys: string[] };
  let file: Buffer;

  beforeAll(async () => {
    d = await makeDoc('Word spec', [
      { title: 'Lighting', itemType: 'Heading' },
      { title: 'Headlights on at dusk', parent: 0 },
      { title: 'Indicators blink at 1.5 Hz', parent: 0 },
    ]);
    file = await download(`${base()}/documents/${d.id}/export?format=docx`);
  });

  it('exports headings and [ID] requirement paragraphs', async () => {
    const xml = strFromU8(unzipSync(new Uint8Array(file))['word/document.xml']!);
    expect(xml).toContain('Heading1');
    expect(xml).toContain(`[${d.keys[1]}]`);
    expect(xml).toContain('Headlights on at dusk');
  });

  it('re-importing the unchanged file changes nothing; an edit updates in place', async () => {
    const same = await upload(author, `documentId=${d.id}`, file, 'spec.docx').expect(200);
    expect(same.body.errors).toEqual([]);
    expect(same.body.items.filter((i: { action: string }) => i.action !== 'unchanged')).toEqual([]);
    expect(same.body.totals).toMatchObject({ created: 0, updated: 0 });

    const files = unzipSync(new Uint8Array(file));
    const xml = strFromU8(files['word/document.xml']!).replace('Indicators blink at 1.5 Hz', 'Indicators blink at 1.0 to 2.0 Hz');
    const { zipSync, strToU8 } = await import('fflate');
    files['word/document.xml'] = strToU8(xml);
    const edited = Buffer.from(zipSync(files));
    const r = await upload(author, `documentId=${d.id}`, edited, 'spec.docx').expect(200);
    expect(r.body.totals).toMatchObject({ created: 0, updated: 1 });
    const rows = await tree(d.id);
    expect(rows[2]!.artifact).toMatchObject({ key: d.keys[2], title: 'Indicators blink at 1.0 to 2.0 Hz' });
  });

  it('exports into a template document', async () => {
    const r = await t.http
      .post(`${base()}/documents/${d.id}/export?format=docx`)
      .set('Authorization', `Bearer ${author.bearer}`)
      .set('Content-Type', 'application/octet-stream')
      .send(file)
      .buffer(true)
      .parse(binary as never)
      .expect(200);
    const xml = strFromU8(unzipSync(new Uint8Array(r.body as Buffer))['word/document.xml']!);
    expect(xml).toContain('Headlights on at dusk');
    await t.http
      .post(`${base()}/documents/${d.id}/export?format=docx`)
      .set('Authorization', `Bearer ${author.bearer}`)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('not a zip'))
      .expect((res) => expect([400, 422]).toContain(res.status));
  });
});

describe('variants', () => {
  let d: { id: string; keys: string[] };
  let basic: string;
  let premium: string;

  beforeAll(async () => {
    await admin.post(`${base()}/features`, { key: 'Vehicle', name: 'Vehicle', kind: 'mandatory' }).expect(201);
    await admin.post(`${base()}/features`, { key: 'Sensor', name: 'Sensor', parentKey: 'Vehicle', kind: 'mandatory' }).expect(201);
    await admin.post(`${base()}/features`, { key: 'Radar', name: 'Radar', parentKey: 'Sensor', kind: 'alternative' }).expect(201);
    await admin.post(`${base()}/features`, { key: 'Camera', name: 'Camera', parentKey: 'Sensor', kind: 'alternative' }).expect(201);
    await admin.post(`${base()}/features`, { key: 'ACC', name: 'Adaptive cruise', parentKey: 'Vehicle', kind: 'optional' }).expect(201);
    d = await makeDoc('Variant spec', [
      { title: 'Common', itemType: 'Heading' },
      { title: 'Warn the driver', parent: 0 },
      { title: 'ACC', itemType: 'Heading', applicability: 'ACC' },
      { title: 'Keep distance', parent: 2 },
      { title: 'Radar range 200 m', parent: 2, applicability: 'Radar' },
      { title: 'Camera range 120 m', applicability: 'Camera AND NOT ACC' },
    ]);
  });

  it('checks applicability rules against the feature model', async () => {
    await author.post(`${base()}/artifacts`, { itemType: 'SystemReq', title: 'x', applicability: 'ACC AND (' }).expect(422);
    await author.post(`${base()}/artifacts`, { itemType: 'SystemReq', title: 'x', applicability: 'Lidar' }).expect(422);
    await author.patch(`${base()}/artifacts/${d.keys[1]}`, { applicability: 'Radar OR Camera' }, 1).expect(200);
    await author.patch(`${base()}/artifacts/${d.keys[1]}`, { applicability: null }, 2).expect(200);
  });

  it('accepts only valid feature selections and completes mandatory features', async () => {
    const bad = await admin.post(`${base()}/variants`, { name: 'Both', features: ['Radar', 'Camera'] }).expect(422);
    expect(JSON.stringify(bad.body)).toMatch(/Radar|Camera/);
    await admin.post(`${base()}/variants`, { name: 'None', features: [] }).expect(422);
    const b = await admin.post(`${base()}/variants`, { name: 'Basic', features: ['Camera'] }).expect(201);
    expect(b.body.features).toEqual(expect.arrayContaining(['Vehicle', 'Sensor', 'Camera']));
    basic = b.body.id;
    premium = (await admin.post(`${base()}/variants`, { name: 'Premium', features: ['Radar', 'ACC'] }).expect(201)).body.id;
    const viewer = await Api.as(t, 'p4i-viewer2');
    await admin.put(`${base()}/members/p4i-viewer2`, { role: 'viewer' }).expect(200);
    await viewer.post(`${base()}/variants`, { name: 'Nope', features: ['Radar'] }).expect(403);
  });

  it('shows the document as each variant sees it; excluding a heading excludes its section', async () => {
    const b = (await author.get(`${base()}/documents/${d.id}/variant-tree?variant=${basic}`).expect(200)).body;
    expect(b.rows.map((r: Row) => `${r.outline} ${r.artifact.title}`)).toEqual(['1 Common', '1.1 Warn the driver', '2 Camera range 120 m']);
    const p = (await author.get(`${base()}/documents/${d.id}/variant-tree?variant=${premium}`).expect(200)).body;
    expect(p.rows.map((r: Row) => r.artifact.title)).toEqual(['Common', 'Warn the driver', 'ACC', 'Keep distance', 'Radar range 200 m']);
    expect(p.excluded).toBe(1);
  });

  it('exports one variant', async () => {
    const x = (await download(`${base()}/documents/${d.id}/export?format=reqif&variant=${basic}`)).toString('utf8');
    expect(x).toContain('Camera range 120 m');
    expect(x).not.toContain('Keep distance');
  });

  it('baselines one variant with the selection frozen', async () => {
    const b = (await author.post(`${base()}/documents/${d.id}/baselines`, { name: 'Basic 1.0', variantId: basic }).expect(201)).body;
    expect(b.nodeCount).toBe(3);
    expect(b.variant).toMatchObject({ name: 'Basic' });
    expect((await author.get(`${base()}/baselines/${b.id}/verify`).expect(200)).body.ok).toBe(true);
    const full = (await author.post(`${base()}/documents/${d.id}/baselines`, { name: 'All 1.0' }).expect(201)).body;
    expect(full.nodeCount).toBe(6);
    expect(full.variant).toBeNull();
  });

  it('branches a variant document and pulls origin changes into unchanged copies', async () => {
    const br = (await author.post(`${base()}/documents/${d.id}/branch`, { title: 'Premium spec', variantId: premium }).expect(201)).body;
    expect(br.copied).toBe(5);
    const rows = await tree(br.id);
    expect(rows.map((r) => r.artifact.title)).toEqual(['Common', 'Warn the driver', 'ACC', 'Keep distance', 'Radar range 200 m']);
    expect(rows.every((r) => !d.keys.includes(r.artifact.key))).toBe(true);
    let st = (await author.get(`${base()}/documents/${br.id}/branch-status`).expect(200)).body;
    expect(st.origin.id).toBe(d.id);
    expect(st.totals.same).toBe(5);

    // Change "Keep distance" in the origin only, and "Warn the driver" on both sides.
    const keep = d.keys[3]!;
    const warn = d.keys[1]!;
    const keepCopy = rows[3]!.artifact.key;
    const warnCopy = rows[1]!.artifact.key;
    const ka = (await author.get(`${base()}/artifacts/${keep}`).expect(200)).body;
    await author.patch(`${base()}/artifacts/${keep}`, { title: 'Keep a 2 s distance' }, ka.versionNumber).expect(200);
    const wa = (await author.get(`${base()}/artifacts/${warn}`).expect(200)).body;
    await author.patch(`${base()}/artifacts/${warn}`, { title: 'Warn the driver audibly' }, wa.versionNumber).expect(200);
    await author.patch(`${base()}/artifacts/${warnCopy}`, { title: 'Warn the driver visibly' }, 1).expect(200);

    st = (await author.get(`${base()}/documents/${br.id}/branch-status`).expect(200)).body;
    const stateOf = (k: string) => st.items.find((i: { key: string }) => i.key === k).state;
    expect(stateOf(keepCopy)).toBe('origin_changed');
    expect(stateOf(warnCopy)).toBe('both_changed');

    const s = (await author.post(`${base()}/documents/${br.id}/branch-sync`, { keys: [keepCopy, warnCopy] }).expect(201)).body;
    expect(s.updated).toEqual([keepCopy]);
    expect(s.skipped).toEqual([{ key: warnCopy, state: 'both_changed' }]);
    expect((await author.get(`${base()}/artifacts/${keepCopy}`).expect(200)).body.title).toBe('Keep a 2 s distance');
    st = (await author.get(`${base()}/documents/${br.id}/branch-status`).expect(200)).body;
    expect(stateOf.call(null, keepCopy)).toBeDefined();
    expect(st.items.find((i: { key: string }) => i.key === keepCopy).state).toBe('same');
  });
});
