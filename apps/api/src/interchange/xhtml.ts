import { XMLParser } from 'fast-xml-parser';
import type { RichTextDoc, RichTextNode } from '@rm/domain';

/**
 * Rich text <-> XHTML, for ReqIF's ATTRIBUTE-VALUE-XHTML (and reused by Word).
 * Covers what the editor produces: paragraphs, headings, lists, block quotes,
 * code blocks, rules, hard breaks, bold/italic/strike/code/underline marks.
 * <object> (embedded files) becomes an `embeddedObject` node so nothing is lost.
 */

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MARK_TAG: Record<string, string> = { bold: 'b', italic: 'i', strike: 's', code: 'code', underline: 'u' };

function inline(nodes: RichTextNode[] | undefined, p: string): string {
  return (nodes ?? [])
    .map((n) => {
      if (n.type === 'hardBreak') return `<${p}br/>`;
      if (n.type === 'embeddedObject') return objectXml(n, p);
      if (n.type !== 'text') return inline(n.content, p);
      let s = esc(n.text ?? '');
      for (const m of n.marks ?? []) {
        const tag = MARK_TAG[m.type];
        if (tag) s = `<${p}${tag}>${s}</${p}${tag}>`;
        else if (m.type === 'link' && typeof m.attrs?.href === 'string') s = `<${p}a href="${esc(m.attrs.href)}">${s}</${p}a>`;
      }
      return s;
    })
    .join('');
}

function objectXml(n: RichTextNode, p: string): string {
  const a = n.attrs ?? {};
  const type = typeof a.type === 'string' ? ` type="${esc(a.type)}"` : '';
  const name = typeof a.name === 'string' ? esc(a.name) : '';
  return `<${p}object data="${esc(String(a.data ?? ''))}"${type}>${name}</${p}object>`;
}

function block(n: RichTextNode, p: string): string {
  switch (n.type) {
    case 'paragraph':
      return `<${p}p>${inline(n.content, p)}</${p}p>`;
    case 'heading': {
      const level = Math.min(Math.max(Number(n.attrs?.level ?? 1), 1), 6);
      return `<${p}h${level}>${inline(n.content, p)}</${p}h${level}>`;
    }
    case 'bulletList':
    case 'orderedList': {
      const tag = n.type === 'bulletList' ? 'ul' : 'ol';
      return `<${p}${tag}>${(n.content ?? []).map((li) => `<${p}li>${(li.content ?? []).map((c) => block(c, p)).join('')}</${p}li>`).join('')}</${p}${tag}>`;
    }
    case 'blockquote':
      return `<${p}blockquote>${(n.content ?? []).map((c) => block(c, p)).join('')}</${p}blockquote>`;
    case 'codeBlock':
      return `<${p}pre>${inline(n.content, p)}</${p}pre>`;
    case 'horizontalRule':
      return `<${p}hr/>`;
    case 'embeddedObject':
      return `<${p}div>${objectXml(n, p)}</${p}div>`;
    default:
      return n.content ? `<${p}div>${(n.content ?? []).map((c) => (c.type === 'text' ? inline([c], p) : block(c, p))).join('')}</${p}div>` : '';
  }
}

/** The body as an XHTML fragment wrapped in one <div>, using the given namespace prefix. */
export function richTextToXhtml(doc: RichTextDoc, prefix = 'xhtml'): string {
  const p = prefix ? `${prefix}:` : '';
  return `<${p}div>${(doc.content ?? []).map((n) => block(n, p)).join('')}</${p}div>`;
}

// ------------------------------------------------------------------ parsing

/** fast-xml-parser preserveOrder node: { tag: children[], ':@': attrs } or { '#text': string }. */
export type XNode = Record<string, unknown>;

export function tagOf(n: XNode): string | null {
  for (const k of Object.keys(n)) if (k !== ':@') return k === '#text' ? null : k;
  return null;
}
export function kids(n: XNode): XNode[] {
  const t = tagOf(n);
  return t ? ((n[t] as XNode[]) ?? []) : [];
}
export function attr(n: XNode, name: string): string | undefined {
  const a = n[':@'] as Record<string, unknown> | undefined;
  const v = a?.[`@_${name}`];
  return v === undefined ? undefined : String(v);
}
export function textOf(n: XNode): string {
  if ('#text' in n) return String(n['#text']);
  return kids(n).map(textOf).join('');
}

export const orderedParser = () =>
  new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    trimValues: false,
    parseTagValue: false,
    parseAttributeValue: false,
    processEntities: true,
    htmlEntities: true,
  });

const MARK_OF: Record<string, string> = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', s: 'strike', strike: 'strike', del: 'strike', u: 'underline', code: 'code' };
const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'hr', 'div', 'table', 'li']);

function inlines(nodes: XNode[], marks: { type: string; attrs?: Record<string, unknown> }[]): RichTextNode[] {
  const out: RichTextNode[] = [];
  for (const n of nodes) {
    const t = tagOf(n);
    if (t === null) {
      const text = String(n['#text'] ?? '').replace(/\s+/g, ' ');
      if (text) out.push(marks.length ? { type: 'text', text, marks: [...marks] } : { type: 'text', text });
      continue;
    }
    if (t === 'br') out.push({ type: 'hardBreak' });
    else if (t === 'object') out.push({ type: 'embeddedObject', attrs: { data: attr(n, 'data') ?? '', type: attr(n, 'type') ?? null, name: textOf(n).trim() || null } });
    else if (MARK_OF[t]) out.push(...inlines(kids(n), [...marks, { type: MARK_OF[t]! }]));
    else if (t === 'a' && attr(n, 'href')) out.push(...inlines(kids(n), [...marks, { type: 'link', attrs: { href: attr(n, 'href') } }]));
    else out.push(...inlines(kids(n), marks));
  }
  // Merge adjacent text with identical marks and trim the ends of the block.
  const merged: RichTextNode[] = [];
  for (const n of out) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === 'text' && n.type === 'text' && JSON.stringify(prev.marks ?? []) === JSON.stringify(n.marks ?? [])) prev.text = (prev.text ?? '') + (n.text ?? '');
    else merged.push({ ...n });
  }
  return merged;
}

function trimBlock(content: RichTextNode[]): RichTextNode[] {
  const c = content.map((n) => ({ ...n }));
  const first = c[0];
  if (first?.type === 'text') first.text = (first.text ?? '').replace(/^\s+/, '');
  const last = c[c.length - 1];
  if (last?.type === 'text') last.text = (last.text ?? '').replace(/\s+$/, '');
  return c.filter((n) => n.type !== 'text' || n.text);
}

function para(content: RichTextNode[]): RichTextNode {
  const c = trimBlock(content);
  return c.length ? { type: 'paragraph', content: c } : { type: 'paragraph' };
}

function blocks(nodes: XNode[]): RichTextNode[] {
  const out: RichTextNode[] = [];
  let pending: XNode[] = [];
  const flush = () => {
    const inl = inlines(pending, []);
    pending = [];
    const c = trimBlock(inl);
    if (c.length) out.push({ type: 'paragraph', content: c });
  };
  for (const n of nodes) {
    const t = tagOf(n);
    if (t === null || !BLOCKS.has(t)) {
      pending.push(n);
      continue;
    }
    flush();
    if (t === 'p') out.push(para(inlines(kids(n), [])));
    else if (/^h[1-6]$/.test(t)) out.push({ type: 'heading', attrs: { level: Number(t[1]) }, content: trimBlock(inlines(kids(n), [])) });
    else if (t === 'ul' || t === 'ol') {
      const items = kids(n)
        .filter((k) => tagOf(k) === 'li')
        .map((li) => {
          const inner = blocks(kids(li));
          return { type: 'listItem', content: inner.length ? inner : [{ type: 'paragraph' }] };
        });
      out.push({ type: t === 'ul' ? 'bulletList' : 'orderedList', content: items });
    } else if (t === 'blockquote') out.push({ type: 'blockquote', content: blocks(kids(n)) });
    else if (t === 'pre') out.push({ type: 'codeBlock', content: [{ type: 'text', text: textOf(n) }] });
    else if (t === 'hr') out.push({ type: 'horizontalRule' });
    else if (t === 'table') {
      // Tables become one paragraph per row, cells separated by " | ", so no text is lost.
      const rows: XNode[] = [];
      const collect = (x: XNode) => kids(x).forEach((k) => (tagOf(k) === 'tr' ? rows.push(k) : collect(k)));
      collect(n);
      for (const r of rows) out.push(para([{ type: 'text', text: kids(r).filter((c) => tagOf(c) === 'td' || tagOf(c) === 'th').map((c) => textOf(c).trim()).join(' | ') }]));
    } else out.push(...blocks(kids(n))); // div, li
  }
  flush();
  return out;
}

/** Parse an XHTML fragment (already parsed with orderedParser) into a rich text doc. */
export function xhtmlNodesToRichText(nodes: XNode[]): RichTextDoc {
  return { type: 'doc', content: blocks(nodes) };
}

export function xhtmlToRichText(xhtml: string): RichTextDoc {
  const parsed = orderedParser().parse(`<root>${xhtml}</root>`) as XNode[];
  const root = parsed.find((n) => tagOf(n) === 'root');
  return xhtmlNodesToRichText(root ? kids(root) : []);
}
