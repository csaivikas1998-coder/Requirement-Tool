import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { PRIORITIES, type ItemTypeDefinition, type Priority, type RichTextDoc, type RichTextNode } from '@rm/domain';
import type { ImportItem, ImportPlan } from './import-engine';
import type { ExportInput } from './reqif';
import { attr, esc, kids, orderedParser, tagOf, type XNode } from './xhtml';

/**
 * Word round trip.
 *
 * Export: headings use Word's built-in Heading 1..9 styles; each requirement is a
 * paragraph in the "RM Requirement" style that starts with its ID in brackets,
 * "[SYS-0042] Title", followed by its body; a grey "RM Attributes" line lists
 * status, priority and attributes. Every item also carries a bookmark named after
 * its ID (RM_SYS_0042), which survives editing in Word. A .docx template can be
 * supplied: its styles, page setup, headers and footers are kept.
 *
 * Import rules (configurable): Heading N paragraphs build the tree; paragraphs in
 * a requirement style, or matching the requirement pattern, start a requirement
 * (with an ID it updates that item, without one it creates a new item); the
 * paragraphs that follow are its body; other text becomes Information items.
 */

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const DEFAULT_REQUIREMENT_STYLES = ['RMRequirement', 'RM Requirement', 'Requirement'];
export const DEFAULT_REQUIREMENT_REGEX = '^\\s*\\[([A-Z][A-Z0-9]{0,7}-\\d{4,})\\]\\s*(.*)$';
const ATTR_SEP = ' · ';

const bookmarkName = (key: string) => `RM_${key.replace('-', '_')}`;
const keyFromBookmark = (name: string) => /^RM_([A-Z][A-Z0-9]{0,7})_(\d{4,})$/.exec(name);

// ------------------------------------------------------------------ export

function runs(nodes: RichTextNode[] | undefined): string {
  return (nodes ?? [])
    .map((n) => {
      if (n.type === 'hardBreak') return '<w:r><w:br/></w:r>';
      if (n.type === 'embeddedObject') return `<w:r><w:t xml:space="preserve">[object: ${esc(String(n.attrs?.name ?? n.attrs?.data ?? ''))}]</w:t></w:r>`;
      if (n.type !== 'text') return runs(n.content);
      const m = new Set((n.marks ?? []).map((x) => x.type));
      const rPr = [m.has('bold') ? '<w:b/>' : '', m.has('italic') ? '<w:i/>' : '', m.has('underline') ? '<w:u w:val="single"/>' : '', m.has('strike') ? '<w:strike/>' : '', m.has('code') ? '<w:rStyle w:val="RMCode"/>' : ''].join('');
      return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(n.text ?? '')}</w:t></w:r>`;
    })
    .join('');
}

function bodyParagraphs(doc: RichTextDoc): string[] {
  const out: string[] = [];
  const visit = (n: RichTextNode, list?: { num: number; level: number }) => {
    switch (n.type) {
      case 'paragraph':
      case 'heading':
      case 'codeBlock': {
        const style = list ? (list.num === 1 ? 'RMListBullet' : 'RMListNumber') : n.type === 'codeBlock' ? 'RMCodeBlock' : null;
        const numPr = list ? `<w:numPr><w:ilvl w:val="${list.level}"/><w:numId w:val="${list.num}"/></w:numPr>` : '';
        out.push(`<w:p>${style || numPr ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${numPr}</w:pPr>` : ''}${runs(n.content)}</w:p>`);
        break;
      }
      case 'bulletList':
      case 'orderedList':
        for (const li of n.content ?? []) for (const c of li.content ?? []) visit(c, { num: n.type === 'bulletList' ? 1 : 2, level: list ? Math.min(list.level + 1, 8) : 0 });
        break;
      case 'horizontalRule':
        out.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr></w:pPr></w:p>');
        break;
      default:
        for (const c of n.content ?? []) visit(c, list);
    }
  };
  for (const n of doc.content ?? []) visit(n);
  return out;
}

const STYLES_XML = (inner: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>${Array.from(
    { length: 9 },
    (_, i) => `<w:style w:type="paragraph" w:styleId="Heading${i + 1}"><w:name w:val="heading ${i + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="${i}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${Math.max(36 - i * 4, 22)}"/></w:rPr></w:style>`,
  ).join('')}${inner}</w:styles>`;

const RM_STYLES =
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="RMRequirement"><w:name w:val="RM Requirement"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="60"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="RMAttributes"><w:name w:val="RM Attributes"/><w:basedOn w:val="Normal"/><w:rPr><w:color w:val="808080"/><w:sz w:val="18"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="RMListBullet"><w:name w:val="RM List Bullet"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="RMListNumber"><w:name w:val="RM List Number"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:customStyle="1" w:styleId="RMCodeBlock"><w:name w:val="RM Code Block"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:customStyle="1" w:styleId="RMId"><w:name w:val="RM Id"/><w:rPr><w:color w:val="1F4E79"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:customStyle="1" w:styleId="RMCode"><w:name w:val="RM Code"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/></w:rPr></w:style>';

const ABSTRACT_NUMS = (base: number) =>
  `<w:abstractNum w:abstractNumId="${base}">${Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')}</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="${base + 1}">${Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${i + 1}."/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')}</w:abstractNum>`;

const NUMBERING_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W_NS}">${ABSTRACT_NUMS(0)}<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;

export function exportDocx(input: ExportInput, template?: Buffer): Buffer {
  const typeDef = new Map(input.itemTypes.map((t) => [t.key, t.definition]));
  const depth = new Map<string, number>();
  const paras: string[] = [`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>${runs([{ type: 'text', text: input.document.title }])}</w:p>`];
  if (input.variant) paras.push(`<w:p><w:pPr><w:pStyle w:val="RMAttributes"/></w:pPr>${runs([{ type: 'text', text: `Variant: ${input.variant.name} (${input.variant.features.join(', ')})` }])}</w:p>`);
  let bm = 0;
  for (const i of input.items) {
    const d = i.parentNodeId ? (depth.get(i.parentNodeId) ?? 0) + 1 : 0;
    depth.set(i.nodeId, d);
    const def = typeDef.get(i.itemType)!;
    const b = ++bm;
    const start = `<w:bookmarkStart w:id="${b}" w:name="${bookmarkName(i.key)}"/>`;
    const end = `<w:bookmarkEnd w:id="${b}"/>`;
    if (def.presentation === 'heading') {
      paras.push(`<w:p><w:pPr><w:pStyle w:val="Heading${Math.min(d + 1, 9)}"/></w:pPr>${start}${runs([{ type: 'text', text: i.title }])}${end}</w:p>`);
      continue;
    }
    if (def.presentation === 'text') {
      const body = bodyParagraphs(i.content);
      if (!body.length) body.push(`<w:p>${runs([{ type: 'text', text: i.title }])}</w:p>`);
      body[0] = body[0]!.replace(/^<w:p>(<w:pPr>.*?<\/w:pPr>)?/, (m) => `${m}${start}`).replace(/<\/w:p>$/, `${end}</w:p>`);
      paras.push(...body);
      continue;
    }
    paras.push(`<w:p><w:pPr><w:pStyle w:val="RMRequirement"/></w:pPr>${start}<w:r><w:rPr><w:rStyle w:val="RMId"/></w:rPr><w:t xml:space="preserve">[${esc(i.key)}] </w:t></w:r>${runs([{ type: 'text', text: i.title }])}${end}</w:p>`);
    paras.push(...bodyParagraphs(i.content));
    const meta = [`Status: ${i.status}`, ...(i.priority ? [`Priority: ${i.priority}`] : [])];
    for (const a of def.attributes) {
      const v = i.attributes[a.key];
      if (v !== undefined && v !== null && v !== '') meta.push(`${a.key}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
    }
    paras.push(`<w:p><w:pPr><w:pStyle w:val="RMAttributes"/></w:pPr>${runs([{ type: 'text', text: meta.join(ATTR_SEP) }])}</w:p>`);
  }
  const defaultSect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';

  if (template) return fillTemplate(template, paras);
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    ),
    'word/styles.xml': strToU8(STYLES_XML(RM_STYLES)),
    'word/numbering.xml': strToU8(NUMBERING_XML),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${paras.join('')}${defaultSect}</w:body></w:document>`),
  };
  return Buffer.from(zipSync(files, { mtime: new Date('2000-01-01T00:00:00Z') }));
}

/** Put the content into a template: keep its styles, numbering, headers, footers and page setup. */
function fillTemplate(template: Buffer, paras: string[]): Buffer {
  const files = unzipSync(new Uint8Array(template));
  const docXml = files['word/document.xml'];
  if (!docXml) throw new Error('the template is not a Word document (no word/document.xml)');
  const doc = strFromU8(docXml);
  const open = /<w:body[^>]*>/.exec(doc);
  const close = doc.lastIndexOf('</w:body>');
  if (!open || close < 0) throw new Error('the template has no document body');
  const body = doc.slice(open.index + open[0].length, close);
  const sect = /<w:sectPr[\s\S]*<\/w:sectPr>\s*$/.exec(body)?.[0] ?? '';
  files['word/document.xml'] = strToU8(`${doc.slice(0, open.index + open[0].length)}${paras.join('')}${sect}${doc.slice(close)}`);
  // Our styles, where the template does not define them itself.
  let styles = files['word/styles.xml'] ? strFromU8(files['word/styles.xml']) : STYLES_XML('');
  const missing = RM_STYLES.match(/<w:style [\s\S]*?<\/w:style>/g)!.filter((s) => !styles.includes(`w:styleId="${/w:styleId="([^"]+)"/.exec(s)![1]}"`));
  styles = styles.replace('</w:styles>', `${missing.join('')}</w:styles>`);
  files['word/styles.xml'] = strToU8(styles);
  // List numbering: ids 1 and 2 if the template has no numbering part, else appended high ids.
  let numbering = files['word/numbering.xml'] ? strFromU8(files['word/numbering.xml']) : null;
  if (!numbering) {
    numbering = NUMBERING_XML;
    const rels = strFromU8(files['word/_rels/document.xml.rels'] ?? strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'));
    files['word/_rels/document.xml.rels'] = strToU8(rels.replace('</Relationships>', '<Relationship Id="rIdRmNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'));
    const ct = strFromU8(files['[Content_Types].xml']!);
    if (!ct.includes('/word/numbering.xml')) files['[Content_Types].xml'] = strToU8(ct.replace('</Types>', '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
  } else if (!numbering.includes('w:numId="9001"')) {
    numbering = numbering.replace(/(<w:numbering[^>]*>)/, `$1${ABSTRACT_NUMS(9001)}`).replace('</w:numbering>', '<w:num w:numId="9001"><w:abstractNumId w:val="9001"/></w:num><w:num w:numId="9002"><w:abstractNumId w:val="9002"/></w:num></w:numbering>');
    files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']!).replace(/<w:numId w:val="1"\/>/g, '<w:numId w:val="9001"/>').replace(/<w:numId w:val="2"\/>/g, '<w:numId w:val="9002"/>'));
    styles = styles.replace(/(w:styleId="RMListBullet"[\s\S]*?)<w:numId w:val="1"\/>/, '$1<w:numId w:val="9001"/>').replace(/(w:styleId="RMListNumber"[\s\S]*?)<w:numId w:val="2"\/>/, '$1<w:numId w:val="9002"/>');
    files['word/styles.xml'] = strToU8(styles);
  }
  files['word/numbering.xml'] = strToU8(numbering);
  return Buffer.from(zipSync(files, { mtime: new Date('2000-01-01T00:00:00Z') }));
}

// ------------------------------------------------------------------ import

export interface DocxImportContext {
  itemTypes: { key: string; prefix?: string; definition: ItemTypeDefinition }[];
  defaultItemType: string;
  requirementStyles?: string[];
  requirementRegex?: string;
}

interface Para {
  n: number;
  styleId: string | null;
  styleName: string | null;
  bookmarks: string[];
  list: { ordered: boolean; level: number } | null;
  inlines: RichTextNode[];
  text: string;
}

function readRuns(p: XNode, out: RichTextNode[], marks: { type: string }[] = []): void {
  for (const k of kids(p)) {
    const t = tagOf(k);
    if (t === 'r') {
      const rPr = kids(k).find((x) => tagOf(x) === 'rPr');
      const on = (tag: string) => {
        const e = rPr ? kids(rPr).find((x) => tagOf(x) === tag) : undefined;
        return !!e && attr(e, 'val') !== 'false' && attr(e, 'val') !== '0' && attr(e, 'val') !== 'none';
      };
      const m = [...marks, ...(on('b') ? [{ type: 'bold' }] : []), ...(on('i') ? [{ type: 'italic' }] : []), ...(on('strike') ? [{ type: 'strike' }] : []), ...(on('u') ? [{ type: 'underline' }] : [])];
      for (const c of kids(k)) {
        const ct = tagOf(c);
        if (ct === 't') {
          const text = kids(c).map((x) => String(x['#text'] ?? '')).join('');
          if (text) out.push(m.length ? { type: 'text', text, marks: m } : { type: 'text', text });
        } else if (ct === 'tab') out.push({ type: 'text', text: '\t' });
        else if (ct === 'br' || ct === 'cr') out.push({ type: 'hardBreak' });
      }
    } else if (t === 'hyperlink' || t === 'smartTag' || t === 'ins' || t === 'fldSimple' || t === 'customXml') readRuns(k, out, marks);
    // w:del (deleted text with tracked changes) is skipped on purpose.
  }
}

function mergeText(nodes: RichTextNode[]): RichTextNode[] {
  const out: RichTextNode[] = [];
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (prev?.type === 'text' && n.type === 'text' && JSON.stringify(prev.marks ?? []) === JSON.stringify(n.marks ?? [])) prev.text = (prev.text ?? '') + (n.text ?? '');
    else out.push({ ...n });
  }
  return out;
}

function plain(nodes: RichTextNode[]): string {
  return nodes.map((n) => (n.type === 'text' ? n.text ?? '' : n.type === 'hardBreak' ? '\n' : '')).join('');
}

export function parseDocx(file: Buffer, c: DocxImportContext): ImportPlan {
  const files = unzipSync(new Uint8Array(file), { filter: (f) => f.name === 'word/document.xml' || f.name === 'word/styles.xml' || f.name === 'word/numbering.xml' });
  const docXml = files['word/document.xml'];
  if (!docXml) throw new Error('not a Word document (no word/document.xml)');
  const parser = orderedParser();
  const styleNames = new Map<string, string>();
  if (files['word/styles.xml']) {
    const s = parser.parse(strFromU8(files['word/styles.xml'])) as XNode[];
    const root = s.find((n) => tagOf(n) === 'styles');
    for (const st of root ? kids(root).filter((k) => tagOf(k) === 'style') : []) {
      const nameEl = kids(st).find((k) => tagOf(k) === 'name');
      if (attr(st, 'styleId')) styleNames.set(attr(st, 'styleId')!, nameEl ? attr(nameEl, 'val') ?? '' : '');
    }
  }
  const ordered = new Set<string>();
  if (files['word/numbering.xml']) {
    const s = parser.parse(strFromU8(files['word/numbering.xml'])) as XNode[];
    const root = s.find((n) => tagOf(n) === 'numbering');
    const decimalAbstract = new Set<string>();
    for (const an of root ? kids(root).filter((k) => tagOf(k) === 'abstractNum') : []) {
      const lvl0 = kids(an).find((k) => tagOf(k) === 'lvl');
      const fmt = lvl0 ? kids(lvl0).find((k) => tagOf(k) === 'numFmt') : undefined;
      if (fmt && attr(fmt, 'val') !== 'bullet') decimalAbstract.add(attr(an, 'abstractNumId')!);
    }
    for (const num of root ? kids(root).filter((k) => tagOf(k) === 'num') : []) {
      const a = kids(num).find((k) => tagOf(k) === 'abstractNumId');
      if (a && decimalAbstract.has(attr(a, 'val')!)) ordered.add(attr(num, 'numId')!);
    }
  }
  const parsed = parser.parse(strFromU8(docXml)) as XNode[];
  const document = parsed.find((n) => tagOf(n) === 'document');
  const body = document ? kids(document).find((k) => tagOf(k) === 'body') : undefined;
  if (!body) throw new Error('the document has no body');

  // Flatten the body into paragraphs (tables: one paragraph per row; content controls: their content).
  const paras: Para[] = [];
  let pn = 0;
  const pushPara = (p: XNode) => {
    pn++;
    const pPr = kids(p).find((k) => tagOf(k) === 'pPr');
    const pStyle = pPr ? kids(pPr).find((k) => tagOf(k) === 'pStyle') : undefined;
    const styleId = pStyle ? attr(pStyle, 'val') ?? null : null;
    const numPr = pPr ? kids(pPr).find((k) => tagOf(k) === 'numPr') : undefined;
    let list: Para['list'] = null;
    if (numPr || styleId === 'RMListBullet' || styleId === 'RMListNumber') {
      const ilvl = numPr ? kids(numPr).find((k) => tagOf(k) === 'ilvl') : undefined;
      const numId = numPr ? kids(numPr).find((k) => tagOf(k) === 'numId') : undefined;
      const id = numId ? attr(numId, 'val') ?? '' : '';
      if (id !== '0') list = { ordered: styleId === 'RMListNumber' || ordered.has(id), level: ilvl ? Number(attr(ilvl, 'val') ?? 0) : 0 };
    }
    const bookmarks = kids(p).filter((k) => tagOf(k) === 'bookmarkStart').map((k) => attr(k, 'name') ?? '');
    const inl: RichTextNode[] = [];
    readRuns(p, inl);
    const merged = mergeText(inl);
    paras.push({ n: pn, styleId, styleName: styleId ? styleNames.get(styleId) ?? null : null, bookmarks, list, inlines: merged, text: plain(merged) });
  };
  const walk = (n: XNode) => {
    for (const k of kids(n)) {
      const t = tagOf(k);
      if (t === 'p') pushPara(k);
      else if (t === 'tbl') {
        for (const tr of kids(k).filter((x) => tagOf(x) === 'tr')) {
          const cells = kids(tr).filter((x) => tagOf(x) === 'tc');
          const text = cells
            .map((tc) => {
              const inl: RichTextNode[] = [];
              for (const p of kids(tc).filter((x) => tagOf(x) === 'p')) readRuns(p, inl);
              return plain(inl).trim();
            })
            .join(' | ');
          pn++;
          paras.push({ n: pn, styleId: null, styleName: null, bookmarks: [], list: null, inlines: text ? [{ type: 'text', text }] : [], text });
        }
      } else if (t === 'sdt') {
        const content = kids(k).find((x) => tagOf(x) === 'sdtContent');
        if (content) walk(content);
      }
    }
  };
  walk(body);

  const reqStyles = (c.requirementStyles ?? DEFAULT_REQUIREMENT_STYLES).map((s) => s.toLowerCase().replace(/\s+/g, ''));
  let re: RegExp;
  try {
    re = new RegExp(c.requirementRegex ?? DEFAULT_REQUIREMENT_REGEX);
  } catch {
    throw new Error('requirementRegex is not a valid regular expression');
  }
  const headingType = c.itemTypes.find((t) => t.definition.presentation === 'heading');
  const infoType = c.itemTypes.find((t) => t.definition.presentation === 'text');
  const fallback = c.itemTypes.find((t) => t.key === c.defaultItemType)!;
  const typeForKey = (key: string) => c.itemTypes.find((t) => t.prefix && key.startsWith(`${t.prefix}-`));
  const headingLevel = (p: Para): number | null => {
    const m = /^heading\s*(\d)$/i.exec(p.styleName ?? '') ?? /^Heading(\d)$/i.exec(p.styleId ?? '');
    return m ? Number(m[1]) : null;
  };
  const isTitle = (p: Para) => /^title$/i.test(p.styleId ?? '') || /^title$/i.test(p.styleName ?? '');
  const bookmarkKey = (p: Para) => {
    for (const b of p.bookmarks) {
      const m = keyFromBookmark(b);
      if (m) return `${m[1]}-${m[2]}`;
    }
    return undefined;
  };

  const warnings: string[] = [];
  const roots: ImportItem[] = [];
  const stack: { level: number; item: ImportItem }[] = [];
  let docTitle: string | null = null;
  let current: { item: ImportItem; body: Para[] } | null = null;
  const place = (item: ImportItem, level: number | null) => {
    if (level !== null) while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.item.children.push(item);
    else roots.push(item);
    if (level !== null) stack.push({ level, item });
  };
  const finish = () => {
    if (!current) return;
    current.item.content = parasToDoc(current.body);
    if (!current.item.title) current.item.title = plain(current.body[0]?.inlines ?? []).split('\n')[0]!.trim().slice(0, 120) || current.item.source;
    current = null;
  };
  const newItem = (source: string, itemType: string, title: string, key?: string): ImportItem => ({
    source,
    matchKey: key,
    matchKeyStrict: !!key,
    itemType,
    title,
    content: { type: 'doc', content: [] },
    plainTextOnly: false,
    attributes: {},
    extension: {},
    children: [],
  });

  for (const p of paras) {
    if (isTitle(p)) {
      docTitle ??= p.text.trim();
      continue;
    }
    const level = headingLevel(p);
    if (level !== null) {
      finish();
      if (!headingType) {
        warnings.push(`paragraph ${p.n}: the project has no heading item type; heading skipped`);
        continue;
      }
      const key = bookmarkKey(p);
      const item = newItem(`paragraph ${p.n}`, headingType.key, p.text.trim() || `Heading ${p.n}`, key);
      item.keepContent = true; // a Word heading is a title only
      place(item, level);
      continue;
    }
    if (p.styleId === 'RMAttributes' || p.styleName === 'RM Attributes') {
      if (current) parseAttributes(p.text, current.item, c.itemTypes.find((t) => t.key === current!.item.itemType)!.definition, warnings, p.n);
      continue;
    }
    const m = re.exec(p.text);
    const styled = reqStyles.includes((p.styleId ?? '').toLowerCase()) || reqStyles.includes((p.styleName ?? '').toLowerCase().replace(/\s+/g, ''));
    if (m || styled) {
      finish();
      const key = (m?.[1] && /^[A-Z][A-Z0-9]{0,7}-\d{4,}$/.test(m[1]) ? m[1] : undefined) ?? bookmarkKey(p);
      const title = (m ? m[2] ?? '' : p.text).trim() || p.text.trim();
      const type = (key ? typeForKey(key) : undefined) ?? fallback;
      const item = newItem(`paragraph ${p.n}`, type.key, title.slice(0, 500), key);
      place(item, null);
      current = { item, body: [] };
      continue;
    }
    if (!p.text.trim() && !p.inlines.some((x) => x.type === 'hardBreak')) continue;
    const bkey = bookmarkKey(p);
    if (current && !bkey) {
      current.body.push(p);
      continue;
    }
    // Free text: starts (or continues) an Information item.
    if (!infoType) {
      warnings.push(`paragraph ${p.n}: text outside a requirement, and the project has no text item type; skipped`);
      continue;
    }
    finish();
    const type = (bkey ? typeForKey(bkey) : undefined) ?? infoType;
    const item = newItem(`paragraph ${p.n}`, type.key, '', bkey);
    item.keepTitle = !!bkey;
    place(item, null);
    current = { item, body: [p] };
  }
  finish();
  return { format: 'docx', title: docTitle || 'Imported Word document', roots, relations: [], warnings };
}

function parasToDoc(paras: Para[]): RichTextDoc {
  const content: RichTextNode[] = [];
  let listStack: { node: RichTextNode; level: number }[] = [];
  for (const p of paras) {
    const para: RichTextNode = p.inlines.length ? { type: 'paragraph', content: p.inlines } : { type: 'paragraph' };
    if (!p.list) {
      listStack = [];
      content.push(p.styleId === 'RMCodeBlock' ? { type: 'codeBlock', content: [{ type: 'text', text: p.text }] } : para);
      continue;
    }
    const type = p.list.ordered ? 'orderedList' : 'bulletList';
    while (listStack.length && listStack[listStack.length - 1]!.level > p.list.level) listStack.pop();
    let top = listStack[listStack.length - 1];
    if (!top || top.level < p.list.level || top.node.type !== type) {
      const list: RichTextNode = { type, content: [] };
      if (top && top.level < p.list.level) {
        const lastItem = top.node.content![top.node.content!.length - 1]!;
        lastItem.content!.push(list);
      } else {
        if (top) listStack.pop();
        content.push(list);
      }
      listStack.push({ node: list, level: p.list.level });
      top = listStack[listStack.length - 1]!;
    }
    top.node.content!.push({ type: 'listItem', content: [para] });
  }
  return { type: 'doc', content };
}

function parseAttributes(text: string, item: ImportItem, def: ItemTypeDefinition, warnings: string[], n: number): void {
  for (const part of text.split(ATTR_SEP)) {
    const m = /^\s*([^:]+):\s*(.*)$/.exec(part);
    if (!m) continue;
    const k = m[1]!.trim();
    const v = m[2]!.trim();
    if (k.toLowerCase() === 'status') item.status = v;
    else if (k.toLowerCase() === 'priority') {
      if ((PRIORITIES as readonly string[]).includes(v.toLowerCase())) item.priority = v.toLowerCase() as Priority;
      else warnings.push(`paragraph ${n}: unknown priority "${v}"`);
    } else {
      const a = def.attributes.find((x) => x.key === k || x.label === k);
      if (!a) {
        item.extension[`word:${k}`] = v;
        continue;
      }
      item.attributes[a.key] =
        a.type === 'integer' || a.type === 'number' ? Number(v) : a.type === 'boolean' ? v === 'true' : a.type === 'multi_enum' ? v.split(/,\s*/).filter(Boolean) : v;
    }
  }
}
