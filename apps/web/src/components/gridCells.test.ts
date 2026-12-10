import { describe, expect, it } from 'vitest';
import type { DocumentRowView } from '@rm/domain';
import { coerce, describeSkipped, fillValue, parseClipboard, planWrites, attrEditor, type CellEditor, type Column } from './gridCells';

const row = (key: string, attrs: Record<string, unknown> = {}, extra: Partial<DocumentRowView['artifact']> = {}): DocumentRowView =>
  ({
    nodeId: `n-${key}`,
    parentNodeId: null,
    rank: 'a',
    depth: 0,
    outline: '1',
    usageCount: 1,
    links: { outgoing: 0, incoming: 0, suspect: 0 },
    artifact: { key, itemType: key.startsWith('H') ? 'Heading' : 'StakeholderReq', title: key, attributes: attrs, versionNumber: 3, locked: false, ...extra },
  }) as unknown as DocumentRowView;

const source: Column = {
  id: 'attr:source',
  label: 'Source',
  value: (r) => r.artifact.attributes.source,
  editor: (r) => (r.artifact.itemType === 'StakeholderReq' ? attrEditor({ key: 'source', label: 'Source', type: 'string' } as never) : null),
};
const ctx = { isHeading: (r: DocumentRowView) => r.artifact.itemType === 'Heading', canEditRow: (r: DocumentRowView) => !r.artifact.locked };

describe('coerce', () => {
  const sel: CellEditor = { kind: 'select', options: ['Test', 'Analysis'], allowEmpty: false, toPatch: () => ({}) };
  it('matches options regardless of case and refuses unknown ones', () => {
    expect(coerce(sel, 'test')).toEqual({ ok: true, value: 'Test' });
    expect(coerce(sel, 'Guess')).toEqual({ ok: false });
    expect(coerce(sel, '')).toEqual({ ok: false });
  });
  it('reads Yes/No, numbers, dates and lists', () => {
    expect(coerce({ kind: 'boolean', toPatch: () => ({}) }, 'Yes')).toEqual({ ok: true, value: true });
    expect(coerce({ kind: 'number', integer: true, toPatch: () => ({}) }, '2.5')).toEqual({ ok: false });
    expect(coerce({ kind: 'number', integer: false, toPatch: () => ({}) }, '2.5')).toEqual({ ok: true, value: 2.5 });
    expect(coerce({ kind: 'date', toPatch: () => ({}) }, '2026-12-10')).toEqual({ ok: true, value: '2026-12-10' });
    expect(coerce({ kind: 'date', toPatch: () => ({}) }, '10/12/2026')).toEqual({ ok: false });
    expect(coerce({ kind: 'multi', options: ['A', 'B'], toPatch: () => ({}) }, 'b, a')).toEqual({ ok: true, value: ['B', 'A'] });
  });
});

describe('planWrites', () => {
  it('fills editable rows, skipping headings, locked rows and rows that already match', () => {
    const rows = [row('STK-1', { source: 'Workshop' }), row('H-1'), row('STK-2'), row('STK-3', {}, { locked: true }), row('STK-4', { source: 'Workshop' })];
    const plan = planWrites(rows.map((r) => ({ row: r, col: source, raw: 'Workshop' })), ctx);
    expect(plan.items.map((i) => i.row.artifact.key)).toEqual(['STK-2']);
    expect(plan.items[0]!.patch).toEqual({ attributes: { source: 'Workshop' } });
    expect(plan.skipped).toEqual({ heading: 1, readOnly: 1, invalid: 0, unchanged: 2 });
    expect(describeSkipped(plan.skipped)).toContain('1 heading');
  });

  it('merges several columns of one row into one patch', () => {
    const title: Column = { id: 'title', label: 'Title', value: (r) => r.artifact.title, editor: () => ({ kind: 'text', toPatch: (v) => ({ title: v }) }), onHeadings: true };
    const r = row('STK-9');
    const plan = planWrites([{ row: r, col: title, raw: 'New title' }, { row: r, col: source, raw: 'Interview' }], ctx);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]!.patch).toEqual({ title: 'New title', attributes: { source: 'Interview' } });
  });

  it('lets headings change their title only, and never to empty', () => {
    const title: Column = { id: 'title', label: 'Title', value: (r) => r.artifact.title, editor: () => ({ kind: 'text', toPatch: (v) => ({ title: v }) }), onHeadings: true };
    const h = row('H-2');
    expect(planWrites([{ row: h, col: title, raw: 'Scope' }], ctx).items).toHaveLength(1);
    expect(planWrites([{ row: h, col: title, raw: '' }], ctx).skipped.invalid).toBe(1);
  });
});

describe('clipboard and fill helpers', () => {
  it('parses tab and newline separated text', () => {
    expect(parseClipboard('a\tb\r\nc\td\n')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });
  it('repeats the source values in both directions', () => {
    expect([0, 1, 2, 3, -1].map((o) => fillValue(['x', 'y'], o))).toEqual(['x', 'y', 'x', 'y', 'y']);
  });
});

describe('item picker search', async () => {
  const { matchesSearch } = await import('./ArtifactPicker');
  it('matches IDs and all title words in any order', () => {
    const a = { key: 'STK-0012', title: 'Driver can stop the vehicle' };
    expect(matchesSearch(a, 'stk-00')).toBe(true);
    expect(matchesSearch(a, 'vehicle driver')).toBe(true);
    expect(matchesSearch(a, 'brake')).toBe(false);
    expect(matchesSearch(a, '')).toBe(true);
  });
});
