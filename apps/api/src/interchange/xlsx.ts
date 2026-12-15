import ExcelJS from 'exceljs';
import { PRIORITIES, plainToRichText, richTextToPlain, type ItemTypeDefinition, type Priority } from '@rm/domain';
import type { ImportItem, ImportPlan } from './import-engine';
import type { ExportInput } from './reqif';

/**
 * Excel round trip. One row per document node, in document order: ID, Level
 * (1 = top), Type, Title, Text, Status, Priority, then one column per custom
 * attribute. A hidden "_rm" sheet remembers which document the file came from.
 * Re-import matches rows by ID; rows without an ID become new items. Formatting
 * of the text is not carried by Excel, so a body is only updated when its plain
 * text actually changed.
 */

const FIXED = ['ID', 'Level', 'Type', 'Title', 'Text', 'Status', 'Priority'] as const;

export async function exportXlsx(input: ExportInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'rm-platform';
  // Fixed dates keep repeated exports of the same data identical.
  wb.created = new Date('2000-01-01T00:00:00Z');
  wb.modified = new Date('2000-01-01T00:00:00Z');
  const ws = wb.addWorksheet('Requirements', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }], properties: { outlineLevelRow: 1 } as never });
  const usedTypes = new Set(input.items.map((i) => i.itemType));
  const attrKeys: string[] = [];
  for (const t of input.itemTypes) {
    if (!usedTypes.has(t.key)) continue;
    for (const a of t.definition.attributes) if (!a.retired && !attrKeys.includes(a.key)) attrKeys.push(a.key);
  }
  const extKeys: string[] = [];
  for (const i of input.items) for (const k of Object.keys((i.extension.xlsx as Record<string, unknown> | undefined) ?? {})) if (k.startsWith('col:') && !extKeys.includes(k)) extKeys.push(k);
  const header = [...FIXED, ...attrKeys, ...extKeys.map((k) => k.slice(4))];
  ws.addRow(header);
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8ECF2' } };
  const depth = new Map<string, number>();
  for (const i of input.items) {
    const d = i.parentNodeId ? (depth.get(i.parentNodeId) ?? 0) + 1 : 0;
    depth.set(i.nodeId, d);
    const def = input.itemTypes.find((t) => t.key === i.itemType)!.definition;
    const row = ws.addRow([
      i.key,
      d + 1,
      i.itemType,
      i.title,
      richTextToPlain(i.content),
      i.status,
      i.priority ?? '',
      ...attrKeys.map((k) => {
        const v = i.attributes[k];
        return v === undefined || v === null ? '' : Array.isArray(v) ? v.join(', ') : (v as string | number | boolean);
      }),
      ...extKeys.map((k) => {
        const v = (i.extension.xlsx as Record<string, unknown> | undefined)?.[k];
        return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : (v as string | number | boolean);
      }),
    ]);
    row.outlineLevel = Math.min(d, 7);
    if (def.presentation === 'heading') row.font = { bold: true };
    row.getCell(5).alignment = { wrapText: true, vertical: 'top' };
  }
  const widths = [12, 7, 16, 40, 70, 14, 10];
  header.forEach((_, n) => (ws.getColumn(n + 1).width = widths[n] ?? 18));
  const meta = wb.addWorksheet('_rm', { state: 'veryHidden' });
  meta.addRow(['format', 'rm-platform document export']);
  meta.addRow(['project', input.projectKey]);
  meta.addRow(['documentId', input.document.id]);
  meta.addRow(['document', input.document.title]);
  if (input.variant) meta.addRow(['variant', input.variant.name]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface XlsxImportContext {
  itemTypes: { key: string; prefix?: string; definition: ItemTypeDefinition }[];
  typeMap: Record<string, string>;
  defaultItemType: string;
}

function cellValue(v: ExcelJS.CellValue): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const o = v as unknown as Record<string, unknown>;
  if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join('');
  if ('result' in o) return cellValue(o.result as ExcelJS.CellValue);
  if ('text' in o) return String(o.text);
  if ('error' in o) return null;
  return String(v);
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_.-]+/g, '');

function convert(type: string, raw: string | number | boolean): unknown {
  const s = typeof raw === 'string' ? raw.trim() : raw;
  switch (type) {
    case 'integer':
    case 'number':
      return typeof s === 'number' ? s : s === '' ? null : Number(s);
    case 'boolean':
      if (typeof s === 'boolean') return s;
      return /^(true|yes|y|1|x)$/i.test(String(s)) ? true : /^(false|no|n|0)$/i.test(String(s)) ? false : s;
    case 'multi_enum':
      return String(s)
        .split(/[,;]\s*/)
        .map((x) => x.trim())
        .filter(Boolean);
    default:
      return typeof s === 'string' ? s : String(s);
  }
}

export async function parseXlsx(file: Buffer, c: XlsxImportContext): Promise<ImportPlan> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file as unknown as ArrayBuffer);
  const meta = wb.getWorksheet('_rm');
  const metaOf = (k: string) => {
    let out: string | undefined;
    meta?.eachRow((r) => {
      if (cellValue(r.getCell(1).value) === k) out = String(cellValue(r.getCell(2).value) ?? '');
    });
    return out;
  };
  const ws = wb.worksheets.find((w) => w.name !== '_rm' && w.state === 'visible') ?? wb.worksheets[0];
  if (!ws) throw new Error('the workbook has no sheet');
  const warnings: string[] = [];
  const headers = new Map<number, string>();
  ws.getRow(1).eachCell((cell, col) => {
    const v = cellValue(cell.value);
    if (v !== null && String(v).trim()) headers.set(col, String(v).trim());
  });
  const colOf = (...names: string[]) => [...headers.entries()].find(([, h]) => names.some((n) => norm(h) === norm(n)))?.[0];
  const cId = colOf('ID', 'Key', 'Identifier');
  const cLevel = colOf('Level', 'Depth');
  const cOutline = colOf('Outline', 'Section', 'No', 'Number');
  const cType = colOf('Type', 'Item type', 'ItemType');
  const cTitle = colOf('Title', 'Name', 'Heading', 'Summary');
  const cText = colOf('Text', 'Description', 'Body', 'Requirement');
  const cStatus = colOf('Status', 'State');
  const cPriority = colOf('Priority');
  if (!cTitle && !cText) throw new Error('expected a Title or Text column in the first row');
  const fixedCols = new Set([cId, cLevel, cOutline, cType, cTitle, cText, cStatus, cPriority].filter((x): x is number => x !== undefined));
  const fallback = c.itemTypes.find((t) => t.key === c.defaultItemType)!;

  const roots: ImportItem[] = [];
  const stack: { level: number; item: ImportItem }[] = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const get = (col: number | undefined) => (col ? cellValue(row.getCell(col).value) : null);
    const id = get(cId);
    const title0 = get(cTitle);
    const text0 = get(cText);
    if ([id, title0, text0].every((v) => v === null || String(v).trim() === '')) return;
    const key = id !== null && String(id).trim() ? String(id).trim() : undefined;
    let level = Number(get(cLevel));
    if (!Number.isInteger(level) || level < 1) {
      const outline = get(cOutline);
      level = outline ? String(outline).split('.').filter(Boolean).length : row.outlineLevel ? row.outlineLevel + 1 : 1;
    }
    // Type: the column (or typeMap), else the ID's prefix, else the default.
    const typeName = get(cType);
    let type = typeName
      ? c.itemTypes.find((t) => t.key === (c.typeMap[String(typeName)] ?? String(typeName))) ?? c.itemTypes.find((t) => norm(t.definition.name) === norm(String(typeName)))
      : undefined;
    if (typeName && !type) warnings.push(`row ${n}: unknown type "${typeName}", imported as ${fallback.key}`);
    if (!type && key) type = c.itemTypes.find((t) => t.prefix && key.startsWith(`${t.prefix}-`));
    type ??= fallback;
    const text = text0 === null ? '' : String(text0);
    const title = (title0 !== null && String(title0).trim() ? String(title0).trim() : text.split('\n')[0]!.trim().slice(0, 120)) || `Row ${n}`;
    const attributes: Record<string, unknown> = {};
    const extension: Record<string, unknown> = {};
    for (const [col, h] of headers) {
      if (fixedCols.has(col)) continue;
      const v = get(col);
      if (v === null || String(v).trim() === '') continue;
      const a = type.definition.attributes.find((x) => norm(x.key) === norm(h) || norm(x.label) === norm(h));
      if (a) attributes[a.key] = convert(a.type, v);
      else extension[`col:${h}`] = v;
    }
    const prio = get(cPriority);
    const status = get(cStatus);
    const item: ImportItem = {
      source: `row ${n}`,
      matchKey: key,
      matchKeyStrict: true,
      itemType: type.key,
      title: title.slice(0, 500),
      content: text.trim() ? plainToRichText(text.replace(/\r\n/g, '\n').trim()) : { type: 'doc', content: [] },
      plainTextOnly: true,
      status: status !== null && String(status).trim() ? String(status).trim() : undefined,
      priority: prio !== null && (PRIORITIES as readonly string[]).includes(String(prio).toLowerCase()) ? (String(prio).toLowerCase() as Priority) : prio === null || String(prio).trim() === '' ? (cPriority ? null : undefined) : undefined,
      attributes,
      extension,
      children: [],
    };
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent && level > parent.level + 1) warnings.push(`row ${n}: level ${level} under level ${parent.level}; placed one level below it`);
    if (parent) parent.item.children.push(item);
    else roots.push(item);
    stack.push({ level: parent ? parent.level + 1 : 1, item });
  });
  return { format: 'xlsx', title: metaOf('document') ?? ws.name, documentIdHint: metaOf('documentId'), roots, relations: [], warnings };
}
