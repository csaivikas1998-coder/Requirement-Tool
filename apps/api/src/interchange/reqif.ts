import type { AttributeDefinition, ItemTypeDefinition, Priority, RichTextDoc } from '@rm/domain';
import { PRIORITIES, plainToRichText } from '@rm/domain';
import { attr, esc, kids, orderedParser, richTextToXhtml, tagOf, textOf, xhtmlNodesToRichText, type XNode } from './xhtml';
import type { ImportItem, ImportPlan, ImportRelation } from './import-engine';

/**
 * ReqIF 1.2 (OMG ReqIF 1.2, schema namespace .../20110401/reqif.xsd).
 *
 * Export is deterministic: the same data always gives byte-identical XML (types,
 * objects and relations in a fixed order; timestamps come from the data).
 * Identifiers are stable: an item keeps the IDENTIFIER it was imported with, or
 * gets "_rm-<uuid>" the first time it leaves this tool.
 */

export const REQIF_NS = 'http://www.omg.org/spec/ReqIF/20110401/reqif.xsd';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

export type ReqifKind = 'STRING' | 'XHTML' | 'INTEGER' | 'REAL' | 'BOOLEAN' | 'DATE' | 'ENUMERATION';

/** An attribute (and its definition) kept in the extension bag because the schema has no place for it. */
export interface ReqifExtensionValue {
  def: { identifier: string; longName: string; kind: ReqifKind; enumValues?: { identifier: string; longName: string }[] };
  value: string | number | boolean | string[];
}

export interface ExportItem {
  artifactId: string;
  nodeId: string;
  parentNodeId: string | null;
  key: string;
  itemType: string;
  title: string;
  content: RichTextDoc;
  status: string;
  priority: Priority | null;
  attributes: Record<string, unknown>;
  lastChange: string;
  identifier: string;
  extension: Record<string, unknown>;
}

export interface ExportInput {
  projectKey: string;
  document: { id: string; title: string; identifier: string; updatedAt: string };
  itemTypes: { key: string; definition: ItemTypeDefinition }[];
  items: ExportItem[];
  links: { identifier: string; linkType: string; linkTypeName: string; sourceId: string; targetId: string; lastChange: string }[];
  variant?: { name: string; features: string[] } | null;
}

const id = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, '_');

function kindOf(a: AttributeDefinition): ReqifKind {
  switch (a.type) {
    case 'integer':
      return 'INTEGER';
    case 'number':
      return 'REAL';
    case 'boolean':
      return 'BOOLEAN';
    case 'date':
      return 'DATE';
    case 'enum':
    case 'multi_enum':
      return 'ENUMERATION';
    default:
      return 'STRING';
  }
}

interface AttrDef {
  identifier: string;
  longName: string;
  kind: ReqifKind;
  datatype: string;
  multiValued?: boolean;
  enumValues?: { identifier: string; longName: string }[];
  /** How to read this attribute's value from an export item. */
  get: (i: ExportItem) => unknown;
}

const isoDate = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00Z` : d);

export function exportReqif(input: ExportInput): string {
  const P = id(input.projectKey);
  const last = input.items.reduce((m, i) => (i.lastChange > m ? i.lastChange : m), input.document.updatedAt);
  const datatypes = new Map<string, string>(); // identifier -> xml
  const dt = (identifier: string, xml: string) => {
    if (!datatypes.has(identifier)) datatypes.set(identifier, xml);
    return identifier;
  };
  const dtString = dt(`_rm-${P}-dt-string`, `<DATATYPE-DEFINITION-STRING IDENTIFIER="_rm-${P}-dt-string" LONG-NAME="String" LAST-CHANGE="${last}" MAX-LENGTH="1000000"/>`);
  const dtXhtml = dt(`_rm-${P}-dt-xhtml`, `<DATATYPE-DEFINITION-XHTML IDENTIFIER="_rm-${P}-dt-xhtml" LONG-NAME="XHTML" LAST-CHANGE="${last}"/>`);
  const simple = (kind: ReqifKind): string => {
    switch (kind) {
      case 'INTEGER':
        return dt(`_rm-${P}-dt-integer`, `<DATATYPE-DEFINITION-INTEGER IDENTIFIER="_rm-${P}-dt-integer" LONG-NAME="Integer" LAST-CHANGE="${last}" MAX="9007199254740991" MIN="-9007199254740991"/>`);
      case 'REAL':
        return dt(`_rm-${P}-dt-real`, `<DATATYPE-DEFINITION-REAL IDENTIFIER="_rm-${P}-dt-real" LONG-NAME="Real" LAST-CHANGE="${last}" ACCURACY="15" MAX="1.7976931348623157E308" MIN="-1.7976931348623157E308"/>`);
      case 'BOOLEAN':
        return dt(`_rm-${P}-dt-boolean`, `<DATATYPE-DEFINITION-BOOLEAN IDENTIFIER="_rm-${P}-dt-boolean" LONG-NAME="Boolean" LAST-CHANGE="${last}"/>`);
      case 'DATE':
        return dt(`_rm-${P}-dt-date`, `<DATATYPE-DEFINITION-DATE IDENTIFIER="_rm-${P}-dt-date" LONG-NAME="Date" LAST-CHANGE="${last}"/>`);
      case 'XHTML':
        return dtXhtml;
      default:
        return dtString;
    }
  };
  const enumDt = (identifier: string, longName: string, values: { identifier: string; longName: string }[]) =>
    dt(
      identifier,
      `<DATATYPE-DEFINITION-ENUMERATION IDENTIFIER="${esc(identifier)}" LONG-NAME="${esc(longName)}" LAST-CHANGE="${last}"><SPECIFIED-VALUES>${values
        .map((v, i) => `<ENUM-VALUE IDENTIFIER="${esc(v.identifier)}" LONG-NAME="${esc(v.longName)}" LAST-CHANGE="${last}"><PROPERTIES><EMBEDDED-VALUE KEY="${i}" OTHER-CONTENT=""/></PROPERTIES></ENUM-VALUE>`)
        .join('')}</SPECIFIED-VALUES></DATATYPE-DEFINITION-ENUMERATION>`,
    );

  // Spec object types: one per item type used, with standard + custom + extension attributes.
  const usedTypes = [...new Set(input.items.map((i) => i.itemType))].sort();
  const typeDefs = new Map<string, { identifier: string; attrs: AttrDef[] }>();
  for (const tk of usedTypes) {
    const t = input.itemTypes.find((x) => x.key === tk)!;
    const T = `_rm-${P}-${id(tk)}`;
    const attrs: AttrDef[] = [
      { identifier: `${T}-foreign-id`, longName: 'ReqIF.ForeignID', kind: 'STRING', datatype: dtString, get: (i) => i.key },
      { identifier: `${T}-name`, longName: t.definition.presentation === 'heading' ? 'ReqIF.ChapterName' : 'ReqIF.Name', kind: 'STRING', datatype: dtString, get: (i) => i.title },
      { identifier: `${T}-text`, longName: 'ReqIF.Text', kind: 'XHTML', datatype: dtXhtml, get: (i) => ((i.content.content ?? []).length ? i.content : null) },
    ];
    const statusValues = t.definition.statuses.map((s, n) => ({ identifier: `${T}-status-${n}`, longName: s }));
    attrs.push({ identifier: `${T}-status`, longName: 'Status', kind: 'ENUMERATION', datatype: enumDt(`${T}-dt-status`, `${tk} status`, statusValues), enumValues: statusValues, get: (i) => [i.status] });
    const prioValues = PRIORITIES.map((p, n) => ({ identifier: `_rm-${P}-priority-${n}`, longName: p }));
    attrs.push({ identifier: `${T}-priority`, longName: 'Priority', kind: 'ENUMERATION', datatype: enumDt(`_rm-${P}-dt-priority`, 'Priority', prioValues), enumValues: prioValues, get: (i) => (i.priority ? [i.priority] : null) });
    for (const a of t.definition.attributes) {
      const kind = kindOf(a);
      const def: AttrDef = { identifier: `${T}-attr-${id(a.key)}`, longName: a.key, kind, datatype: '', get: (i) => i.attributes[a.key] ?? null };
      if (kind === 'ENUMERATION') {
        def.enumValues = (a.options ?? []).map((o, n) => ({ identifier: `${T}-attr-${id(a.key)}-${n}`, longName: o }));
        def.datatype = enumDt(`${T}-dt-${id(a.key)}`, `${tk} ${a.label}`, def.enumValues);
        def.multiValued = a.type === 'multi_enum';
        def.get = (i) => {
          const v = i.attributes[a.key];
          return v === undefined || v === null ? null : Array.isArray(v) ? v : [v];
        };
      } else def.datatype = simple(kind);
      attrs.push(def);
    }
    // Extension attributes of this type's items, with their original definitions.
    const extDefs = new Map<string, AttrDef>();
    for (const i of input.items.filter((x) => x.itemType === tk)) {
      for (const [k, raw] of Object.entries((i.extension.reqif as Record<string, unknown> | undefined) ?? {})) {
        if (k.startsWith('reqif:')) {
          const e = raw as ReqifExtensionValue;
          if (extDefs.has(e.def.identifier) || attrs.some((a) => a.longName === e.def.longName)) continue;
          const d: AttrDef = { identifier: e.def.identifier, longName: e.def.longName, kind: e.def.kind, datatype: '', get: (x) => ((x.extension.reqif as Record<string, ReqifExtensionValue> | undefined)?.[k]?.value ?? null) };
          if (e.def.kind === 'ENUMERATION') {
            d.enumValues = e.def.enumValues ?? [];
            d.datatype = enumDt(`${e.def.identifier}-dt`, e.def.longName, d.enumValues);
            d.multiValued = true;
          } else d.datatype = simple(e.def.kind);
          extDefs.set(e.def.identifier, d);
        } else if (!extDefs.has(`${T}-ext-${id(k)}`) && !attrs.some((a) => a.longName === k)) {
          extDefs.set(`${T}-ext-${id(k)}`, {
            identifier: `${T}-ext-${id(k)}`,
            longName: k,
            kind: 'STRING',
            datatype: dtString,
            get: (x) => {
              const v = (x.extension.reqif as Record<string, unknown> | undefined)?.[k];
              return v === undefined || v === null ? null : typeof v === 'string' ? v : JSON.stringify(v);
            },
          });
        }
      }
    }
    attrs.push(...[...extDefs.values()].sort((a, b) => a.identifier.localeCompare(b.identifier)));
    typeDefs.set(tk, { identifier: T, attrs });
  }

  const attrDefXml = (a: AttrDef) => {
    const tag = `ATTRIBUTE-DEFINITION-${a.kind}`;
    const multi = a.kind === 'ENUMERATION' ? ` MULTI-VALUED="${a.multiValued ? 'true' : 'false'}"` : '';
    return `<${tag} IDENTIFIER="${esc(a.identifier)}" LONG-NAME="${esc(a.longName)}" LAST-CHANGE="${last}"${multi}><TYPE><DATATYPE-DEFINITION-${a.kind}-REF>${esc(a.datatype)}</DATATYPE-DEFINITION-${a.kind}-REF></TYPE></${tag}>`;
  };

  const valueXml = (a: AttrDef, v: unknown): string | null => {
    if (v === null || v === undefined || v === '') return null;
    const defRef = `<DEFINITION><ATTRIBUTE-DEFINITION-${a.kind}-REF>${esc(a.identifier)}</ATTRIBUTE-DEFINITION-${a.kind}-REF></DEFINITION>`;
    switch (a.kind) {
      case 'XHTML': {
        const body = typeof v === 'string' ? richTextToXhtml(plainToRichText(v)) : richTextToXhtml(v as RichTextDoc);
        return `<ATTRIBUTE-VALUE-XHTML>${defRef}<THE-VALUE>${body}</THE-VALUE></ATTRIBUTE-VALUE-XHTML>`;
      }
      case 'ENUMERATION': {
        const vals = (Array.isArray(v) ? v : [v]).map(String);
        const refs = vals.map((x) => a.enumValues?.find((e) => e.longName === x || e.identifier === x)?.identifier).filter((x): x is string => !!x);
        if (!refs.length) return null;
        return `<ATTRIBUTE-VALUE-ENUMERATION>${defRef}<VALUES>${refs.map((r) => `<ENUM-VALUE-REF>${esc(r)}</ENUM-VALUE-REF>`).join('')}</VALUES></ATTRIBUTE-VALUE-ENUMERATION>`;
      }
      case 'DATE':
        return `<ATTRIBUTE-VALUE-DATE THE-VALUE="${esc(isoDate(String(v)))}">${defRef}</ATTRIBUTE-VALUE-DATE>`;
      case 'BOOLEAN':
        return `<ATTRIBUTE-VALUE-BOOLEAN THE-VALUE="${v === true || v === 'true' ? 'true' : 'false'}">${defRef}</ATTRIBUTE-VALUE-BOOLEAN>`;
      default:
        return `<ATTRIBUTE-VALUE-${a.kind} THE-VALUE="${esc(String(v))}">${defRef}</ATTRIBUTE-VALUE-${a.kind}>`;
    }
  };

  const objects = input.items.map((i) => {
    const t = typeDefs.get(i.itemType)!;
    const values = t.attrs.map((a) => valueXml(a, a.get(i))).filter((x): x is string => !!x);
    return `<SPEC-OBJECT IDENTIFIER="${esc(i.identifier)}" LAST-CHANGE="${i.lastChange}" LONG-NAME="${esc(i.key)}"><TYPE><SPEC-OBJECT-TYPE-REF>${t.identifier}</SPEC-OBJECT-TYPE-REF></TYPE><VALUES>${values.join('')}</VALUES></SPEC-OBJECT>`;
  });

  const relTypes = [...new Map(input.links.map((l) => [l.linkType, l.linkTypeName])).entries()].sort(([a], [b]) => a.localeCompare(b));
  const identOf = new Map(input.items.map((i) => [i.artifactId, i.identifier]));
  const relations = [...input.links]
    .sort((a, b) => a.identifier.localeCompare(b.identifier))
    .map(
      (l) =>
        `<SPEC-RELATION IDENTIFIER="${esc(l.identifier)}" LAST-CHANGE="${l.lastChange}"><TYPE><SPEC-RELATION-TYPE-REF>_rm-${P}-rel-${id(l.linkType)}</SPEC-RELATION-TYPE-REF></TYPE><SOURCE><SPEC-OBJECT-REF>${esc(identOf.get(l.sourceId)!)}</SPEC-OBJECT-REF></SOURCE><TARGET><SPEC-OBJECT-REF>${esc(identOf.get(l.targetId)!)}</SPEC-OBJECT-REF></TARGET></SPEC-RELATION>`,
    );

  const children = new Map<string | null, ExportItem[]>();
  for (const i of input.items) {
    const list = children.get(i.parentNodeId) ?? [];
    list.push(i);
    children.set(i.parentNodeId, list);
  }
  const hierarchy = (parent: string | null): string => {
    const list = children.get(parent) ?? [];
    if (!list.length) return '';
    return `<CHILDREN>${list
      .map((i) => `<SPEC-HIERARCHY IDENTIFIER="_rm-node-${i.nodeId}" LAST-CHANGE="${i.lastChange}"><OBJECT><SPEC-OBJECT-REF>${esc(i.identifier)}</SPEC-OBJECT-REF></OBJECT>${hierarchy(i.nodeId)}</SPEC-HIERARCHY>`)
      .join('')}</CHILDREN>`;
  };

  const specTypes = [
    ...[...typeDefs.entries()].map(([tk, t]) => `<SPEC-OBJECT-TYPE IDENTIFIER="${t.identifier}" LONG-NAME="${esc(tk)}" LAST-CHANGE="${last}"><SPEC-ATTRIBUTES>${t.attrs.map(attrDefXml).join('')}</SPEC-ATTRIBUTES></SPEC-OBJECT-TYPE>`),
    ...relTypes.map(([k, name]) => `<SPEC-RELATION-TYPE IDENTIFIER="_rm-${P}-rel-${id(k)}" LONG-NAME="${esc(k)}" DESC="${esc(name)}" LAST-CHANGE="${last}"/>`),
    `<SPECIFICATION-TYPE IDENTIFIER="_rm-${P}-spec-type" LONG-NAME="Document" LAST-CHANGE="${last}"/>`,
  ];

  const comment = input.variant ? `Variant ${input.variant.name}: ${input.variant.features.join(', ')}` : `Document ${input.document.title}`;
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<REQ-IF xmlns="${REQIF_NS}" xmlns:xhtml="${XHTML_NS}">`,
    `<THE-HEADER><REQ-IF-HEADER IDENTIFIER="_rm-header-${input.document.id}"><COMMENT>${esc(comment)}</COMMENT><CREATION-TIME>${last}</CREATION-TIME><REPOSITORY-ID>${esc(input.projectKey)}</REPOSITORY-ID><REQ-IF-TOOL-ID>rm-platform</REQ-IF-TOOL-ID><REQ-IF-VERSION>1.0</REQ-IF-VERSION><SOURCE-TOOL-ID>rm-platform</SOURCE-TOOL-ID><TITLE>${esc(input.document.title)}</TITLE></REQ-IF-HEADER></THE-HEADER>`,
    `<CORE-CONTENT><REQ-IF-CONTENT>`,
    `<DATATYPES>${[...datatypes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, x]) => x).join('')}</DATATYPES>`,
    `<SPEC-TYPES>${specTypes.join('')}</SPEC-TYPES>`,
    `<SPEC-OBJECTS>${objects.join('')}</SPEC-OBJECTS>`,
    `<SPEC-RELATIONS>${relations.join('')}</SPEC-RELATIONS>`,
    `<SPECIFICATIONS><SPECIFICATION IDENTIFIER="${esc(input.document.identifier)}" LONG-NAME="${esc(input.document.title)}" LAST-CHANGE="${last}"><TYPE><SPECIFICATION-TYPE-REF>_rm-${P}-spec-type</SPECIFICATION-TYPE-REF></TYPE>${hierarchy(null)}</SPECIFICATION></SPECIFICATIONS>`,
    `</REQ-IF-CONTENT></CORE-CONTENT>`,
    `</REQ-IF>`,
    '',
  ].join('\n');
}

// ------------------------------------------------------------------ import

interface ParsedAttrDef {
  identifier: string;
  longName: string;
  kind: ReqifKind;
  enumValues: Map<string, string>; // enum value identifier -> long name
  enumList: { identifier: string; longName: string }[];
}

export interface ReqifImportContext {
  itemTypes: { key: string; definition: ItemTypeDefinition }[];
  typeMap: Record<string, string>;
  defaultItemType: string;
}

const child = (n: XNode, tag: string) => kids(n).find((k) => tagOf(k) === tag);
const children = (n: XNode, tag: string) => kids(n).filter((k) => tagOf(k) === tag);
const deep = (n: XNode | undefined, ...path: string[]): XNode | undefined => path.reduce<XNode | undefined>((cur, t) => (cur ? child(cur, t) : undefined), n);
const refText = (n: XNode | undefined) => (n ? textOf(n).trim() : '');

const norm = (s: string) => s.toLowerCase().replace(/[\s_.-]+/g, '');

/** Read a .reqif file into an import plan. */
export function parseReqif(xml: string, c: ReqifImportContext): ImportPlan {
  const parsed = orderedParser().parse(xml) as XNode[];
  const root = parsed.find((n) => tagOf(n) === 'REQ-IF');
  if (!root) throw new Error('not a ReqIF file: no <REQ-IF> root element');
  const content = deep(root, 'CORE-CONTENT', 'REQ-IF-CONTENT');
  if (!content) throw new Error('no CORE-CONTENT / REQ-IF-CONTENT');
  const warnings: string[] = [];

  // Datatypes: identifier -> kind (+ enum values).
  const dtKind = new Map<string, ReqifKind>();
  const dtEnum = new Map<string, { identifier: string; longName: string }[]>();
  for (const d of kids(child(content, 'DATATYPES') ?? {})) {
    const t = tagOf(d);
    if (!t?.startsWith('DATATYPE-DEFINITION-')) continue;
    const kind = t.slice('DATATYPE-DEFINITION-'.length) as ReqifKind;
    const ident = attr(d, 'IDENTIFIER')!;
    dtKind.set(ident, kind);
    if (kind === 'ENUMERATION') {
      dtEnum.set(
        ident,
        children(child(d, 'SPECIFIED-VALUES') ?? {}, 'ENUM-VALUE').map((v) => ({ identifier: attr(v, 'IDENTIFIER')!, longName: attr(v, 'LONG-NAME') ?? attr(v, 'IDENTIFIER')! })),
      );
    }
  }

  // Spec types.
  const objectTypes = new Map<string, { longName: string; attrs: Map<string, ParsedAttrDef> }>();
  const relationTypes = new Map<string, string>();
  for (const t of kids(child(content, 'SPEC-TYPES') ?? {})) {
    const tag = tagOf(t);
    const ident = attr(t, 'IDENTIFIER')!;
    const longName = attr(t, 'LONG-NAME') ?? ident;
    if (tag === 'SPEC-RELATION-TYPE') relationTypes.set(ident, longName);
    if (tag !== 'SPEC-OBJECT-TYPE') continue;
    const attrs = new Map<string, ParsedAttrDef>();
    for (const a of kids(child(t, 'SPEC-ATTRIBUTES') ?? {})) {
      const at = tagOf(a);
      if (!at?.startsWith('ATTRIBUTE-DEFINITION-')) continue;
      const kind = at.slice('ATTRIBUTE-DEFINITION-'.length) as ReqifKind;
      const dtRef = refText(deep(a, 'TYPE', `DATATYPE-DEFINITION-${kind}-REF`));
      const enumList = dtEnum.get(dtRef) ?? [];
      attrs.set(attr(a, 'IDENTIFIER')!, { identifier: attr(a, 'IDENTIFIER')!, longName: attr(a, 'LONG-NAME') ?? attr(a, 'IDENTIFIER')!, kind, enumValues: new Map(enumList.map((e) => [e.identifier, e.longName])), enumList });
    }
    objectTypes.set(ident, { longName, attrs });
  }

  const findItemType = (reqifTypeName: string, reqifTypeId: string): { key: string; definition: ItemTypeDefinition } | null => {
    const mapped = c.typeMap[reqifTypeName] ?? c.typeMap[reqifTypeId];
    if (mapped) return c.itemTypes.find((t) => t.key === mapped) ?? null;
    return c.itemTypes.find((t) => norm(t.key) === norm(reqifTypeName) || norm(t.definition.name) === norm(reqifTypeName)) ?? null;
  };
  const headingType = c.itemTypes.find((t) => t.definition.presentation === 'heading');
  const fallback = c.itemTypes.find((t) => t.key === c.defaultItemType);
  if (!fallback) throw new Error(`default item type ${c.defaultItemType} is not in this project`);
  const unmappedTypes = new Set<string>();

  // Spec objects -> import items (children filled from the hierarchy later).
  const items = new Map<string, ImportItem>();
  for (const o of children(child(content, 'SPEC-OBJECTS') ?? {}, 'SPEC-OBJECT')) {
    const ident = attr(o, 'IDENTIFIER')!;
    const typeRef = refText(deep(o, 'TYPE', 'SPEC-OBJECT-TYPE-REF'));
    const ot = objectTypes.get(typeRef);
    const values = new Map<string, { def: ParsedAttrDef; value: string | number | boolean | string[]; xhtml?: XNode[] }>();
    for (const v of kids(child(o, 'VALUES') ?? {})) {
      const vt = tagOf(v);
      if (!vt?.startsWith('ATTRIBUTE-VALUE-')) continue;
      const kind = vt.slice('ATTRIBUTE-VALUE-'.length) as ReqifKind;
      const defId = refText(deep(v, 'DEFINITION', `ATTRIBUTE-DEFINITION-${kind}-REF`));
      const def = ot?.attrs.get(defId) ?? { identifier: defId, longName: defId, kind, enumValues: new Map(), enumList: [] };
      if (kind === 'XHTML') {
        const tv = child(v, 'THE-VALUE');
        const nodes = tv ? kids(tv) : [];
        values.set(defId, { def, value: textOf(tv ?? {}).trim(), xhtml: nodes });
      } else if (kind === 'ENUMERATION') {
        const refs = children(child(v, 'VALUES') ?? {}, 'ENUM-VALUE-REF').map((r) => refText(r));
        values.set(defId, { def, value: refs.map((r) => def.enumValues.get(r) ?? r) });
      } else {
        const raw = attr(v, 'THE-VALUE') ?? '';
        values.set(defId, { def, value: kind === 'INTEGER' || kind === 'REAL' ? Number(raw) : kind === 'BOOLEAN' ? raw === 'true' : kind === 'DATE' ? raw.slice(0, 10) : raw });
      }
    }
    const byName = (...names: string[]) => [...values.values()].find((x) => names.some((n) => norm(x.def.longName) === norm(n)));
    const used = new Set<string>();
    const take = (...names: string[]) => {
      const v = byName(...names);
      if (v) used.add(v.def.identifier);
      return v;
    };
    const foreignId = take('ReqIF.ForeignID', 'ForeignID', 'ID', 'Object Identifier');
    const chapter = take('ReqIF.ChapterName', 'ChapterName');
    const name = take('ReqIF.Name', 'Name', 'Title', 'Object Heading');
    const text = take('ReqIF.Text', 'Text', 'Object Text', 'Description', 'ReqIF.Description');
    const status = take('Status', 'State');
    const priority = take('Priority');

    let type = ot ? findItemType(ot.longName, typeRef) : null;
    if (!type && chapter && !text?.value) type = headingType ?? null;
    if (!type) {
      if (ot) unmappedTypes.add(ot.longName);
      type = fallback;
    }
    const content: RichTextDoc = text?.xhtml ? xhtmlNodesToRichText(text.xhtml) : text ? plainToRichText(String(text.value)) : { type: 'doc', content: [] };
    const plain = text ? String(text.value) : '';
    const title = String(chapter?.value || name?.value || plain.split('\n')[0]!.slice(0, 120) || attr(o, 'LONG-NAME') || ident).trim().slice(0, 500) || ident;

    const attributes: Record<string, unknown> = {};
    const extension: Record<string, unknown> = {};
    for (const v of values.values()) {
      if (used.has(v.def.identifier)) continue;
      const a = type.definition.attributes.find((x) => !x.retired && (norm(x.key) === norm(v.def.longName) || norm(x.label) === norm(v.def.longName)));
      if (a) {
        attributes[a.key] = a.type === 'multi_enum' ? (Array.isArray(v.value) ? v.value : [v.value]) : Array.isArray(v.value) ? v.value[0] : a.type === 'text' || a.type === 'string' ? String(v.value) : v.value;
        continue;
      }
      extension[`reqif:${v.def.longName}`] = {
        def: { identifier: v.def.identifier, longName: v.def.longName, kind: v.def.kind, ...(v.def.kind === 'ENUMERATION' ? { enumValues: v.def.enumList } : {}) },
        value: v.value,
      } satisfies ReqifExtensionValue;
    }
    const fid = foreignId ? String(foreignId.value) : undefined;
    const ourKey = fid && /^[A-Z][A-Z0-9]{0,7}-\d{4,}$/.test(fid) ? fid : undefined;
    if (fid && !ourKey) extension['reqif:ReqIF.ForeignID'] = { def: { identifier: foreignId!.def.identifier, longName: 'Source.ForeignID', kind: 'STRING' }, value: fid } satisfies ReqifExtensionValue;
    const statusValue = status ? (Array.isArray(status.value) ? status.value[0] : String(status.value)) : undefined;
    const prioValue = priority ? String(Array.isArray(priority.value) ? priority.value[0] : priority.value).toLowerCase() : undefined;
    items.set(ident, {
      source: ident,
      externalId: ident,
      matchKey: ourKey,
      itemType: type.key,
      title,
      content,
      status: statusValue,
      priority: prioValue && (PRIORITIES as readonly string[]).includes(prioValue) ? (prioValue as Priority) : undefined,
      attributes,
      extension,
      children: [],
    });
  }
  if (unmappedTypes.size) warnings.push(`no item type matches ReqIF type(s) ${[...unmappedTypes].join(', ')}; imported as ${fallback.key} (map them with typeMap)`);

  // Relations.
  const relations: ImportRelation[] = children(child(content, 'SPEC-RELATIONS') ?? {}, 'SPEC-RELATION').map((r) => {
    const typeRef = refText(deep(r, 'TYPE', 'SPEC-RELATION-TYPE-REF'));
    return {
      externalId: attr(r, 'IDENTIFIER'),
      type: relationTypes.get(typeRef) ?? typeRef,
      sourceRef: refText(deep(r, 'SOURCE', 'SPEC-OBJECT-REF')),
      targetRef: refText(deep(r, 'TARGET', 'SPEC-OBJECT-REF')),
    };
  });

  // Hierarchy: the first specification becomes the document.
  const specs = children(child(content, 'SPECIFICATIONS') ?? {}, 'SPECIFICATION');
  if (specs.length > 1) warnings.push(`the file has ${specs.length} specifications; only the first ("${attr(specs[0]!, 'LONG-NAME') ?? ''}") is imported`);
  const spec = specs[0];
  const placed = new Set<string>();
  const build = (n: XNode | undefined): ImportItem[] => {
    const out: ImportItem[] = [];
    for (const h of children(child(n ?? {}, 'CHILDREN') ?? {}, 'SPEC-HIERARCHY')) {
      const objRef = refText(deep(h, 'OBJECT', 'SPEC-OBJECT-REF'));
      const base = items.get(objRef);
      if (!base) {
        warnings.push(`hierarchy entry ${attr(h, 'IDENTIFIER')} points at unknown object ${objRef}`);
        continue;
      }
      if (placed.has(objRef)) {
        warnings.push(`${objRef} appears more than once in the hierarchy; placed once`);
        continue;
      }
      placed.add(objRef);
      base.children = build(h);
      out.push(base);
    }
    return out;
  };
  const roots = build(spec);
  // Objects outside the hierarchy still come in (at the end), so nothing is dropped.
  for (const [ident, item] of items) if (!placed.has(ident)) roots.push(item);

  const header = deep(root, 'THE-HEADER', 'REQ-IF-HEADER');
  const title = (spec && attr(spec, 'LONG-NAME')) || refText(deep(header, 'TITLE')) || 'Imported ReqIF';
  return { format: 'reqif', title, documentExternalId: spec ? attr(spec, 'IDENTIFIER') : undefined, roots, relations, warnings };
}
