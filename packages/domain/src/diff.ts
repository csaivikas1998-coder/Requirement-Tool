import { canonicalJson } from './canonical';
import type { RichTextDoc } from './content';

/**
 * Deterministic structural diff of two document snapshots (baseline vs baseline,
 * or baseline vs live) and word-level diff of requirement bodies.
 * Pure functions: the API builds the snapshots, this decides what changed.
 */

export interface SnapshotRow {
  artifactId: string;
  key: string;
  nodeId: string;
  /** Artifact of the parent node (null at top level). Artifacts are the stable identity across snapshots. */
  parentArtifactId: string | null;
  position: number;
  depth: number;
  outline: string;
  versionId: string;
  versionNumber: number;
  itemType: string;
  title: string;
  content: RichTextDoc;
  contentText: string;
  status: string;
  priority: string | null;
  attributes: Record<string, unknown>;
  contentHash: string;
}

export interface SnapshotLink {
  linkId: string;
  linkType: string;
  sourceKey: string;
  targetKey: string;
  sourceVersionNumber: number;
  targetVersionNumber: number;
  isSuspect: boolean;
}

export interface Snapshot {
  rows: SnapshotRow[];
  links: SnapshotLink[];
}

export interface WordSegment {
  op: 'equal' | 'insert' | 'delete';
  text: string;
}

export interface FieldChange {
  field: string;
  label: string;
  from: unknown;
  to: unknown;
  /** Word-level diff for text fields. */
  words?: WordSegment[];
  /** Body: the plain text is the same but formatting or structure changed. */
  formattingOnly?: boolean;
}

export type DiffKind = 'added' | 'removed' | 'modified' | 'moved' | 'moved+modified' | 'unchanged';

export interface DiffEntry {
  artifactId: string;
  key: string;
  kind: DiffKind;
  from: SnapshotRow | null;
  to: SnapshotRow | null;
  moved: boolean;
  modified: boolean;
  semanticChange: boolean;
  changes: FieldChange[];
}

export interface LinkDiff {
  added: SnapshotLink[];
  removed: SnapshotLink[];
  /** Same link, suspect flag or tracked versions differ. */
  changed: { from: SnapshotLink; to: SnapshotLink }[];
}

export interface SnapshotDiff {
  entries: DiffEntry[];
  links: LinkDiff;
  summary: { added: number; removed: number; modified: number; moved: number; unchanged: number };
}

// ------------------------------------------------------------------ LCS helpers

/** Indices (in a and b) of one longest common subsequence. Deterministic: ties prefer skipping from `a`. */
function lcsPairs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): [number, number][] {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = eq(a[i]!, b[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i]!, b[j]!)) {
      out.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/**
 * LCS that, among the longest common subsequences, keeps the one whose matched
 * items moved least (sum of `cost`). Used for sibling order, so the item the user
 * actually dragged is the one reported as moved.
 */
function lcsPairsMinCost<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean, cost: (i: number, j: number) => number): [number, number][] {
  const n = a.length;
  const m = b.length;
  const len: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const cst: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const better = (l1: number, c1: number, l2: number, c2: number) => l1 > l2 || (l1 === l2 && c1 < c2);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      let l = len[i + 1]![j]!;
      let c = cst[i + 1]![j]!;
      if (better(len[i]![j + 1]!, cst[i]![j + 1]!, l, c)) {
        l = len[i]![j + 1]!;
        c = cst[i]![j + 1]!;
      }
      if (eq(a[i]!, b[j]!) && better(len[i + 1]![j + 1]! + 1, cst[i + 1]![j + 1]! + cost(i, j), l, c)) {
        l = len[i + 1]![j + 1]! + 1;
        c = cst[i + 1]![j + 1]! + cost(i, j);
      }
      len[i]![j] = l;
      cst[i]![j] = c;
    }
  }
  const out: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i]!, b[j]!) && len[i]![j] === len[i + 1]![j + 1]! + 1 && cst[i]![j] === cst[i + 1]![j + 1]! + cost(i, j)) {
      out.push([i, j]);
      i++;
      j++;
    } else if (len[i]![j] === len[i + 1]![j] && cst[i]![j] === cst[i + 1]![j]) i++;
    else j++;
  }
  return out;
}

/** Above this many cells the word diff falls back to "all deleted, all inserted". */
const MAX_WORD_DIFF_CELLS = 4_000_000;

export function tokenizeWords(s: string): string[] {
  return s.split(/(\s+)/).filter((t) => t.length > 0);
}

/** Word-level diff (whitespace is kept as its own tokens so the text can be rebuilt exactly). */
export function diffWords(from: string, to: string): WordSegment[] {
  if (from === to) return from ? [{ op: 'equal', text: from }] : [];
  const a = tokenizeWords(from);
  const b = tokenizeWords(to);
  const raw: WordSegment[] = [];
  if (a.length * b.length > MAX_WORD_DIFF_CELLS) {
    if (from) raw.push({ op: 'delete', text: from });
    if (to) raw.push({ op: 'insert', text: to });
    return raw;
  }
  const pairs = lcsPairs(a, b, (x, y) => x === y);
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length] as [number, number]]) {
    while (i < pi) raw.push({ op: 'delete', text: a[i++]! });
    while (j < pj) raw.push({ op: 'insert', text: b[j++]! });
    if (pi < a.length) {
      raw.push({ op: 'equal', text: a[pi]! });
      i = pi + 1;
      j = pj + 1;
    }
  }
  // Merge neighbours with the same op; keep deletes before inserts in a changed run.
  const out: WordSegment[] = [];
  for (const s of raw) {
    const last = out[out.length - 1];
    if (last && last.op === s.op) last.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

// ------------------------------------------------------------------ snapshot diff

const same = (x: unknown, y: unknown) => canonicalJson(x) === canonicalJson(y);

function fieldChanges(f: SnapshotRow, t: SnapshotRow): FieldChange[] {
  const out: FieldChange[] = [];
  if (f.title !== t.title) out.push({ field: 'title', label: 'Title', from: f.title, to: t.title, words: diffWords(f.title, t.title) });
  if (!same(f.content, t.content)) {
    const formattingOnly = f.contentText === t.contentText;
    out.push({ field: 'body', label: 'Text', from: f.contentText, to: t.contentText, words: diffWords(f.contentText, t.contentText), formattingOnly });
  }
  if (f.status !== t.status) out.push({ field: 'status', label: 'Status', from: f.status, to: t.status });
  if (f.priority !== t.priority) out.push({ field: 'priority', label: 'Priority', from: f.priority, to: t.priority });
  const keys = [...new Set([...Object.keys(f.attributes), ...Object.keys(t.attributes)])].sort();
  for (const k of keys) {
    if (!same(f.attributes[k] ?? null, t.attributes[k] ?? null)) {
      out.push({ field: `attr:${k}`, label: k, from: f.attributes[k] ?? null, to: t.attributes[k] ?? null });
    }
  }
  return out;
}

/** Items that moved: parent changed, or out of order relative to siblings present on both sides under the same parent. */
function movedIds(from: SnapshotRow[], to: SnapshotRow[]): Set<string> {
  const moved = new Set<string>();
  const fromById = new Map(from.map((r) => [r.artifactId, r]));
  const toById = new Map(to.map((r) => [r.artifactId, r]));
  for (const t of to) {
    const f = fromById.get(t.artifactId);
    if (f && f.parentArtifactId !== t.parentArtifactId) moved.add(t.artifactId);
  }
  // Index of each item among all its siblings (common or not) on each side, for the "moved least" tie-break.
  const siblingIndex = (rows: SnapshotRow[]) => {
    const idx = new Map<string, number>();
    const count = new Map<string, number>();
    for (const r of [...rows].sort((x, y) => x.position - y.position)) {
      const k = r.parentArtifactId ?? '';
      idx.set(r.artifactId, count.get(k) ?? 0);
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    return idx;
  };
  const fIdx = siblingIndex(from);
  const tIdx = siblingIndex(to);
  const groups = (rows: SnapshotRow[], other: Map<string, SnapshotRow>) => {
    const g = new Map<string, string[]>();
    for (const r of [...rows].sort((x, y) => x.position - y.position)) {
      const o = other.get(r.artifactId);
      if (!o || o.parentArtifactId !== r.parentArtifactId) continue; // only siblings common to both sides
      const k = r.parentArtifactId ?? '';
      g.set(k, [...(g.get(k) ?? []), r.artifactId]);
    }
    return g;
  };
  const gf = groups(from, toById);
  const gt = groups(to, fromById);
  for (const [parent, tIds] of gt) {
    const fIds = gf.get(parent) ?? [];
    const pairs = lcsPairsMinCost(fIds, tIds, (x, y) => x === y, (i, j) => Math.abs(fIdx.get(fIds[i]!)! - tIdx.get(tIds[j]!)!));
    const keep = new Set(pairs.map(([, j]) => tIds[j]!));
    for (const id of tIds) if (!keep.has(id)) moved.add(id);
  }
  return moved;
}

function linkDiff(from: SnapshotLink[], to: SnapshotLink[]): LinkDiff {
  const f = new Map(from.map((l) => [l.linkId, l]));
  const t = new Map(to.map((l) => [l.linkId, l]));
  const byKey = (x: SnapshotLink, y: SnapshotLink) => `${x.sourceKey} ${x.linkType} ${x.targetKey}`.localeCompare(`${y.sourceKey} ${y.linkType} ${y.targetKey}`);
  return {
    added: to.filter((l) => !f.has(l.linkId)).sort(byKey),
    removed: from.filter((l) => !t.has(l.linkId)).sort(byKey),
    changed: to
      .filter((l) => {
        const o = f.get(l.linkId);
        return o && (o.isSuspect !== l.isSuspect || o.sourceVersionNumber !== l.sourceVersionNumber || o.targetVersionNumber !== l.targetVersionNumber);
      })
      .map((l) => ({ from: f.get(l.linkId)!, to: l }))
      .sort((x, y) => byKey(x.to, y.to)),
  };
}

/**
 * Compare two snapshots. Entries come in display order: the "to" outline order,
 * with removed items placed after the item that preceded them on the "from" side.
 */
export function diffSnapshots(from: Snapshot, to: Snapshot): SnapshotDiff {
  const fromRows = [...from.rows].sort((a, b) => a.position - b.position);
  const toRows = [...to.rows].sort((a, b) => a.position - b.position);
  const fromById = new Map(fromRows.map((r) => [r.artifactId, r]));
  const toById = new Map(toRows.map((r) => [r.artifactId, r]));
  const moved = movedIds(fromRows, toRows);

  const entry = (f: SnapshotRow | null, t: SnapshotRow | null): DiffEntry => {
    const id = (t ?? f)!.artifactId;
    const key = (t ?? f)!.key;
    if (!f) return { artifactId: id, key, kind: 'added', from: null, to: t, moved: false, modified: false, semanticChange: true, changes: [] };
    if (!t) return { artifactId: id, key, kind: 'removed', from: f, to: null, moved: false, modified: false, semanticChange: true, changes: [] };
    const changes = f.versionId === t.versionId ? [] : fieldChanges(f, t);
    const isMoved = moved.has(id);
    const modified = changes.length > 0;
    const kind: DiffKind = isMoved && modified ? 'moved+modified' : isMoved ? 'moved' : modified ? 'modified' : 'unchanged';
    return { artifactId: id, key, kind, from: f, to: t, moved: isMoved, modified, semanticChange: f.contentHash !== t.contentHash, changes };
  };

  const entries: DiffEntry[] = toRows.map((t) => entry(fromById.get(t.artifactId) ?? null, t));
  // Place each removed row after its nearest preceding "from" row already in the output.
  for (let i = 0; i < fromRows.length; i++) {
    const r = fromRows[i]!;
    if (toById.has(r.artifactId)) continue;
    let at = 0;
    for (let k = i - 1; k >= 0; k--) {
      const idx = entries.findIndex((e) => e.artifactId === fromRows[k]!.artifactId);
      if (idx >= 0) {
        at = idx + 1;
        break;
      }
    }
    while (at < entries.length && entries[at]!.kind === 'removed' && entries[at]!.from!.position < r.position) at++;
    entries.splice(at, 0, entry(r, null));
  }

  const summary = { added: 0, removed: 0, modified: 0, moved: 0, unchanged: 0 };
  for (const e of entries) {
    if (e.kind === 'added') summary.added++;
    else if (e.kind === 'removed') summary.removed++;
    else if (e.kind === 'unchanged') summary.unchanged++;
    else {
      if (e.modified) summary.modified++;
      if (e.moved) summary.moved++;
    }
  }
  return { entries, links: linkDiff(from.links, to.links), summary };
}
