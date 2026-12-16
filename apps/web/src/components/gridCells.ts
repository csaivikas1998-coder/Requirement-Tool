import type { AttributeDefinition, DocumentRowView, UpdateArtifactInput } from '@rm/domain';

/**
 * Cell editing rules for the grid, kept free of React so fill, paste and the
 * inline editor share one set of checks (and can be unit tested).
 */

export type CellEditor =
  | { kind: 'text'; toPatch: (v: string) => UpdateArtifactInput }
  | { kind: 'number'; integer: boolean; toPatch: (v: number | null) => UpdateArtifactInput }
  | { kind: 'date'; toPatch: (v: string | null) => UpdateArtifactInput }
  | { kind: 'select'; options: string[]; allowEmpty: boolean; optionLabel?: (o: string) => string; toPatch: (v: string | null) => UpdateArtifactInput }
  | { kind: 'boolean'; toPatch: (v: boolean | null) => UpdateArtifactInput }
  | { kind: 'multi'; options: string[]; toPatch: (v: string[] | null) => UpdateArtifactInput };

/** A grid column: a built-in field or a custom attribute. */
export interface Column {
  id: string;
  label: string;
  width?: number;
  value: (r: DocumentRowView) => unknown;
  /** Present when the cell can be edited inline for this row. */
  editor?: (r: DocumentRowView) => CellEditor | null;
  /** Shown (and editable) on heading rows. Everything else is blank and read-only there. */
  onHeadings?: boolean;
  /** What the column sorts by, when not its displayed value (e.g. a rank). Blank (null) sorts last. */
  sortValue?: (r: DocumentRowView) => unknown;
  /** A fixed list to filter by (a dropdown) instead of free text; matched exactly against `filterValue`. */
  filterOptions?: { value: string; label: string }[];
  filterValue?: (r: DocumentRowView) => string;
}

export function display(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

export function attrEditor(def: AttributeDefinition): CellEditor {
  const patch = (v: unknown): UpdateArtifactInput => ({ attributes: { [def.key]: v } });
  switch (def.type) {
    case 'integer':
    case 'number':
      return { kind: 'number', integer: def.type === 'integer', toPatch: patch };
    case 'boolean':
      return { kind: 'boolean', toPatch: patch };
    case 'date':
      return { kind: 'date', toPatch: patch };
    case 'enum':
      return { kind: 'select', options: def.options ?? [], allowEmpty: !def.required, toPatch: patch };
    case 'multi_enum':
      return { kind: 'multi', options: def.options ?? [], toPatch: patch };
    default:
      return { kind: 'text', toPatch: (v) => patch(v === '' ? null : v) };
  }
}

type Coerced = { ok: true; value: unknown } | { ok: false };

const empty = (raw: unknown) => raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '') || (Array.isArray(raw) && raw.length === 0);

/**
 * Turn a copied value (another cell's value, or pasted text) into a value this
 * cell accepts, or refuse it. Options match without regard to case.
 */
export function coerce(editor: CellEditor, raw: unknown): Coerced {
  const text = Array.isArray(raw) ? raw.join(', ') : raw === null || raw === undefined ? '' : typeof raw === 'boolean' ? (raw ? 'Yes' : 'No') : String(raw).trim();
  switch (editor.kind) {
    case 'text':
      // Titles cannot be empty; other text attributes can be cleared.
      return { ok: true, value: text };
    case 'number': {
      if (empty(raw)) return { ok: true, value: null };
      const n = typeof raw === 'number' ? raw : Number(text);
      if (Number.isNaN(n) || (editor.integer && !Number.isInteger(n))) return { ok: false };
      return { ok: true, value: n };
    }
    case 'date':
      if (empty(raw)) return { ok: true, value: null };
      return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) ? { ok: true, value: text } : { ok: false };
    case 'select': {
      if (empty(raw)) return editor.allowEmpty ? { ok: true, value: null } : { ok: false };
      const hit = editor.options.find((o) => o.toLowerCase() === text.toLowerCase());
      return hit ? { ok: true, value: hit } : { ok: false };
    }
    case 'boolean': {
      if (empty(raw)) return { ok: true, value: null };
      const t = text.toLowerCase();
      if (['yes', 'true', 'y', '1'].includes(t)) return { ok: true, value: true };
      if (['no', 'false', 'n', '0'].includes(t)) return { ok: true, value: false };
      return { ok: false };
    }
    case 'multi': {
      if (empty(raw)) return { ok: true, value: null };
      const parts = Array.isArray(raw) ? raw.map(String) : text.split(',').map((s) => s.trim()).filter(Boolean);
      const out: string[] = [];
      for (const p of parts) {
        const hit = editor.options.find((o) => o.toLowerCase() === p.toLowerCase());
        if (!hit) return { ok: false };
        if (!out.includes(hit)) out.push(hit);
      }
      return { ok: true, value: out.length ? out : null };
    }
  }
}

export function toPatch(editor: CellEditor, value: unknown): UpdateArtifactInput {
  // Each editor's toPatch takes the value type `coerce` produced for it.
  return (editor.toPatch as (v: unknown) => UpdateArtifactInput)(value);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface CellWrite {
  row: DocumentRowView;
  col: Column;
  raw: unknown;
}

export interface WritePlan {
  /** One merged patch per changed row, in row order. */
  items: { row: DocumentRowView; patch: UpdateArtifactInput }[];
  changedCells: number;
  skipped: { heading: number; readOnly: number; invalid: number; unchanged: number };
}

/**
 * Work out what a fill or paste would change. Rows that are headings, locked for
 * this user, lack the attribute, or would get a value the cell does not accept are
 * skipped, never forced.
 */
export function planWrites(writes: CellWrite[], ctx: { isHeading: (r: DocumentRowView) => boolean; canEditRow: (r: DocumentRowView) => boolean }): WritePlan {
  const plan: WritePlan = { items: [], changedCells: 0, skipped: { heading: 0, readOnly: 0, invalid: 0, unchanged: 0 } };
  const byRow = new Map<string, { row: DocumentRowView; patch: UpdateArtifactInput }>();
  for (const w of writes) {
    if (ctx.isHeading(w.row) && !w.col.onHeadings) {
      plan.skipped.heading++;
      continue;
    }
    const ed = ctx.canEditRow(w.row) ? (w.col.editor?.(w.row) ?? null) : null;
    if (!ed) {
      plan.skipped.readOnly++;
      continue;
    }
    const c = coerce(ed, w.raw);
    if (!c.ok || (w.col.id === 'title' && !c.value)) {
      plan.skipped.invalid++;
      continue;
    }
    const current = w.col.value(w.row);
    const normalisedCurrent = current === '' ? null : current;
    const normalisedNext = c.value === '' ? null : c.value;
    if (same(normalisedCurrent, normalisedNext)) {
      plan.skipped.unchanged++;
      continue;
    }
    const p = toPatch(ed, c.value);
    const entry = byRow.get(w.row.nodeId) ?? { row: w.row, patch: {} };
    entry.patch = { ...entry.patch, ...p, attributes: p.attributes || entry.patch.attributes ? { ...entry.patch.attributes, ...p.attributes } : undefined };
    if (!entry.patch.attributes) delete entry.patch.attributes;
    byRow.set(w.row.nodeId, entry);
    plan.changedCells++;
  }
  plan.items = [...byRow.values()];
  return plan;
}

/** Plain-language summary of what was skipped, for the toast. */
export function describeSkipped(s: WritePlan['skipped']): string {
  const parts: string[] = [];
  if (s.heading) parts.push(`${s.heading} heading${s.heading > 1 ? 's' : ''}`);
  if (s.readOnly) parts.push(`${s.readOnly} read-only (locked, no permission, or the item type has no such field)`);
  if (s.invalid) parts.push(`${s.invalid} with a value the cell does not accept`);
  if (s.unchanged) parts.push(`${s.unchanged} already had that value`);
  return parts.length ? `Skipped ${parts.join(', ')}.` : '';
}

/**
 * Split clipboard text into rows and columns (tab separated, as Excel and
 * Google Sheets copy). A single trailing newline is ignored.
 */
export function parseClipboard(text: string): string[][] {
  const t = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (t === '') return [['']];
  return t.split('\n').map((line) => line.split('\t'));
}

/**
 * Source values repeat across the target rows, like Excel's fill handle.
 * `offset` is the target row's distance from the first source row (may be negative).
 */
export function fillValue<T>(source: T[], offset: number): T {
  const n = source.length;
  return source[((offset % n) + n) % n]!;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * Rows ordered by one column. Section headings are left out (a sorted list has
 * no sections), blanks go last either way, and ties keep outline order.
 */
export function sortRows(rows: DocumentRowView[], col: Column, dir: 'asc' | 'desc', isHeading: (r: DocumentRowView) => boolean): DocumentRowView[] {
  const key = (r: DocumentRowView) => (col.sortValue ? col.sortValue(r) : col.value(r));
  const blank = (v: unknown) => v === null || v === undefined || v === '';
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, k: key(r) }))
    .filter(({ r }) => !isHeading(r))
    .sort((a, b) => {
      if (blank(a.k) !== blank(b.k)) return blank(a.k) ? 1 : -1;
      if (blank(a.k)) return a.i - b.i;
      const c = typeof a.k === 'number' && typeof b.k === 'number' ? a.k - b.k : collator.compare(display(a.k), display(b.k));
      return c ? c * sign : a.i - b.i;
    })
    .map(({ r }) => r);
}
