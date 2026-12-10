import { describe, expect, it } from 'vitest';
import { diffSnapshots, diffWords, roleAllows, type Snapshot, type SnapshotRow } from './index';

const rebuild = (segs: { op: string; text: string }[], side: 'from' | 'to') =>
  segs.filter((s) => s.op === 'equal' || s.op === (side === 'from' ? 'delete' : 'insert')).map((s) => s.text).join('');

describe('diffWords', () => {
  it('finds word-level changes and rebuilds both sides exactly', () => {
    const a = 'The vehicle shall brake within 2 s on dry roads.';
    const b = 'The vehicle shall stop within 1.5 s on dry and wet roads.';
    const d = diffWords(a, b);
    expect(rebuild(d, 'from')).toBe(a);
    expect(rebuild(d, 'to')).toBe(b);
    expect(d.filter((s) => s.op === 'delete').map((s) => s.text.trim())).toEqual(['brake', '2']);
    expect(d.filter((s) => s.op === 'insert').map((s) => s.text.trim())).toEqual(['stop', '1.5', 'and wet']);
  });
  it('handles empty and identical text', () => {
    expect(diffWords('', '')).toEqual([]);
    expect(diffWords('same', 'same')).toEqual([{ op: 'equal', text: 'same' }]);
    expect(diffWords('', 'new')).toEqual([{ op: 'insert', text: 'new' }]);
    expect(diffWords('old', '')).toEqual([{ op: 'delete', text: 'old' }]);
  });
  it('is deterministic', () => {
    expect(diffWords('a b a b', 'b a b a')).toEqual(diffWords('a b a b', 'b a b a'));
  });
});

function row(id: string, parent: string | null, position: number, over: Partial<SnapshotRow> = {}): SnapshotRow {
  return {
    artifactId: id,
    key: id.toUpperCase(),
    nodeId: `n-${id}`,
    parentArtifactId: parent,
    position,
    depth: parent ? 1 : 0,
    outline: String(position),
    versionId: `${id}-v1`,
    versionNumber: 1,
    itemType: 'SystemReq',
    title: `Title ${id}`,
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `Text ${id}` }] }] },
    contentText: `Text ${id}`,
    status: 'Draft',
    priority: null,
    attributes: {},
    contentHash: `${id}-h1`,
    ...over,
  };
}
const snap = (rows: SnapshotRow[]): Snapshot => ({ rows, links: [] });

describe('diffSnapshots', () => {
  const base = [row('h', null, 0), row('a', 'h', 1), row('b', 'h', 2), row('c', 'h', 3), row('d', 'h', 4)];

  it('reports nothing for identical snapshots', () => {
    const d = diffSnapshots(snap(base), snap(base));
    expect(d.summary).toEqual({ added: 0, removed: 0, modified: 0, moved: 0, unchanged: 5 });
  });

  it('an insertion does not make later siblings "moved"', () => {
    const to = [row('h', null, 0), row('a', 'h', 1), row('x', 'h', 2), row('b', 'h', 3), row('c', 'h', 4), row('d', 'h', 5)];
    const d = diffSnapshots(snap(base), snap(to));
    expect(d.summary).toEqual({ added: 1, removed: 0, modified: 0, moved: 0, unchanged: 5 });
  });

  it('reports only the dragged item as moved', () => {
    const to = [row('h', null, 0), row('d', 'h', 1), row('a', 'h', 2), row('b', 'h', 3), row('c', 'h', 4)];
    const d = diffSnapshots(snap(base), snap(to));
    expect(d.entries.filter((e) => e.moved).map((e) => e.key)).toEqual(['D']);
  });

  it('a parent change is a move', () => {
    const to = [row('h', null, 0), row('a', 'h', 1), row('b', 'a', 2), row('c', 'h', 3), row('d', 'h', 4)];
    const d = diffSnapshots(snap(base), snap(to));
    expect(d.entries.find((e) => e.key === 'B')!.moved).toBe(true);
    expect(d.summary.moved).toBe(1);
  });

  it('reports field changes, formatting-only body changes, and keeps removed rows in place', () => {
    const bold = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Text b', marks: [{ type: 'bold' }] }] }] };
    const to = [
      row('h', null, 0),
      row('a', 'h', 1, { versionId: 'a-v2', versionNumber: 2, status: 'Approved', attributes: { asil: 'B' } }),
      row('b', 'h', 2, { versionId: 'b-v2', versionNumber: 2, content: bold }),
      row('d', 'h', 3),
    ];
    const d = diffSnapshots(snap(base), snap(to));
    expect(d.entries.map((e) => `${e.key}:${e.kind}`)).toEqual(['H:unchanged', 'A:modified', 'B:modified', 'C:removed', 'D:unchanged']);
    const a = d.entries.find((e) => e.key === 'A')!;
    expect(a.changes.map((c) => c.field)).toEqual(['status', 'attr:asil']);
    expect(a.semanticChange).toBe(false);
    const b = d.entries.find((e) => e.key === 'B')!;
    expect(b.changes).toEqual([expect.objectContaining({ field: 'body', formattingOnly: true })]);
  });

  it('compares links by id', () => {
    const l = { linkId: 'l1', linkType: 'satisfies', sourceKey: 'B', targetKey: 'A', sourceVersionNumber: 1, targetVersionNumber: 1, isSuspect: false };
    const d = diffSnapshots(
      { rows: base, links: [l, { ...l, linkId: 'l2' }] },
      { rows: base, links: [{ ...l, isSuspect: true, targetVersionNumber: 2 }, { ...l, linkId: 'l3' }] },
    );
    expect(d.links.added.map((x) => x.linkId)).toEqual(['l3']);
    expect(d.links.removed.map((x) => x.linkId)).toEqual(['l2']);
    expect(d.links.changed).toHaveLength(1);
  });
});

describe('Phase 2 permissions', () => {
  it('authors manage links, suspects and baselines; reviewers and viewers do not', () => {
    for (const p of ['link.create', 'link.delete', 'link.clear_suspect', 'baseline.create'] as const) {
      expect(roleAllows('admin', p)).toBe(true);
      expect(roleAllows('author', p)).toBe(true);
      expect(roleAllows('reviewer', p)).toBe(false);
      expect(roleAllows('viewer', p)).toBe(false);
    }
  });
});
