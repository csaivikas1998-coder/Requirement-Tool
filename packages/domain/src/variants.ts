import { z } from 'zod';
import { ReasonSchema } from './api';

/**
 * Phase 4 Variant Management. A feature model (tree of features), variants (valid
 * feature selections) and applicability rules on items: boolean expressions over
 * feature keys, e.g. `ACC AND (Radar OR Camera) AND NOT Trailer`.
 */

export const FEATURE_KINDS = ['mandatory', 'optional', 'alternative', 'or'] as const;
export const FeatureKindSchema = z.enum(FEATURE_KINDS);
export type FeatureKind = z.infer<typeof FeatureKindSchema>;
export const FeatureKeySchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/, 'feature keys are letters, digits and _ (e.g. ACC, Trailer_Hitch)');
const RESERVED = new Set(['AND', 'OR', 'NOT', 'TRUE', 'FALSE']);

export const CreateFeatureSchema = z
  .object({
    key: FeatureKeySchema.refine((k) => !RESERVED.has(k.toUpperCase()), 'AND, OR, NOT, TRUE and FALSE are reserved'),
    name: z.string().trim().min(1).max(200),
    description: z.string().max(2000).optional(),
    parentKey: FeatureKeySchema.nullable().optional(),
    kind: FeatureKindSchema.default('optional'),
  })
  .strict();
export type CreateFeatureInput = z.input<typeof CreateFeatureSchema>;

export const UpdateFeatureSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    parentKey: FeatureKeySchema.nullable().optional(),
    kind: FeatureKindSchema.optional(),
    retired: z.boolean().optional(),
  })
  .strict();
export type UpdateFeatureInput = z.infer<typeof UpdateFeatureSchema>;

export interface FeatureView {
  key: string;
  name: string;
  description: string | null;
  parentKey: string | null;
  kind: FeatureKind;
  retired: boolean;
  versionNumber: number;
}

export const CreateVariantSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2000).optional(),
    features: z.array(FeatureKeySchema).max(1000),
  })
  .strict();
export type CreateVariantInput = z.infer<typeof CreateVariantSchema>;

export const UpdateVariantSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).nullable().optional(),
    features: z.array(FeatureKeySchema).max(1000).optional(),
  })
  .strict();
export type UpdateVariantInput = z.infer<typeof UpdateVariantSchema>;

export interface VariantView {
  id: string;
  name: string;
  description: string | null;
  /** The selection, completed with implied (mandatory) features. */
  features: string[];
  versionNumber: number;
  createdAt: string;
  updatedAt: string;
  /** Problems against the current feature model (it may have changed since). */
  problems: string[];
}

export const BranchDocumentSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    /** Copy only what this variant includes ("derive a variant specification"). */
    variantId: z.string().uuid().optional(),
    reason: ReasonSchema.optional(),
  })
  .strict();
export type BranchDocumentInput = z.infer<typeof BranchDocumentSchema>;

export const BRANCH_STATES = ['same', 'branch_changed', 'origin_changed', 'both_changed', 'origin_deleted'] as const;
export type BranchState = (typeof BRANCH_STATES)[number];

export interface BranchItemStatus {
  key: string;
  title: string;
  originKey: string;
  originTitle: string;
  /** The origin version the branch item is based on, and the origin's current version. */
  baseVersion: number;
  originVersion: number;
  state: BranchState;
}

export interface BranchStatusView {
  document: { id: string; title: string };
  origin: { id: string; title: string } | null;
  branchedAt: string | null;
  variantId: string | null;
  items: BranchItemStatus[];
  totals: Record<BranchState, number>;
}

export const SyncBranchSchema = z
  .object({
    /** Branch item keys to update from their origin. Only items whose origin alone changed are pulled. */
    keys: z.array(z.string()).min(1).max(1000),
    reason: ReasonSchema.optional(),
  })
  .strict();
export type SyncBranchInput = z.infer<typeof SyncBranchSchema>;

// ------------------------------------------------------------------ applicability expressions

export type ApplicabilityExpr =
  | { op: 'feature'; key: string }
  | { op: 'const'; value: boolean }
  | { op: 'not'; arg: ApplicabilityExpr }
  | { op: 'and' | 'or'; args: ApplicabilityExpr[] };

export class ApplicabilityError extends Error {}

function tokenize(src: string): string[] {
  const tokens: string[] = [];
  const re = /\s*(\(|\)|&&|\|\||&|\||!|[A-Za-z][A-Za-z0-9_]*)/y;
  let i = 0;
  while (i < src.length) {
    if (/^\s+$/.test(src.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new ApplicabilityError(`unexpected "${src.slice(i).trim().slice(0, 10)}" at position ${i + 1}`);
    tokens.push(m[1]!);
    i = re.lastIndex;
  }
  return tokens;
}

/** Parse `ACC AND (Radar OR Camera) AND NOT Trailer`. Also accepts &, |, ! and &&, ||. Empty = applies everywhere. */
export function parseApplicability(src: string): ApplicabilityExpr {
  const tokens = tokenize(src);
  if (tokens.length === 0) return { op: 'const', value: true };
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (t: string | undefined, ...ops: string[]) => t !== undefined && ops.includes(t.toUpperCase());
  const parseOr = (): ApplicabilityExpr => {
    const args = [parseAnd()];
    while (isOp(peek(), 'OR', '|', '||')) {
      pos++;
      args.push(parseAnd());
    }
    return args.length === 1 ? args[0]! : { op: 'or', args };
  };
  const parseAnd = (): ApplicabilityExpr => {
    const args = [parseNot()];
    while (isOp(peek(), 'AND', '&', '&&')) {
      pos++;
      args.push(parseNot());
    }
    return args.length === 1 ? args[0]! : { op: 'and', args };
  };
  const parseNot = (): ApplicabilityExpr => {
    if (isOp(peek(), 'NOT', '!')) {
      pos++;
      return { op: 'not', arg: parseNot() };
    }
    return parseAtom();
  };
  const parseAtom = (): ApplicabilityExpr => {
    const t = peek();
    if (t === undefined) throw new ApplicabilityError('the rule ends too early');
    if (t === '(') {
      pos++;
      const e = parseOr();
      if (peek() !== ')') throw new ApplicabilityError('missing )');
      pos++;
      return e;
    }
    if (t === ')' || isOp(t, 'AND', 'OR', '&', '|', '&&', '||')) throw new ApplicabilityError(`unexpected "${t}"`);
    pos++;
    if (t.toUpperCase() === 'TRUE') return { op: 'const', value: true };
    if (t.toUpperCase() === 'FALSE') return { op: 'const', value: false };
    return { op: 'feature', key: t };
  };
  const e = parseOr();
  if (pos < tokens.length) throw new ApplicabilityError(`unexpected "${tokens[pos]}"`);
  return e;
}

export function evaluateApplicability(e: ApplicabilityExpr, selected: ReadonlySet<string>): boolean {
  switch (e.op) {
    case 'feature':
      return selected.has(e.key);
    case 'const':
      return e.value;
    case 'not':
      return !evaluateApplicability(e.arg, selected);
    case 'and':
      return e.args.every((a) => evaluateApplicability(a, selected));
    case 'or':
      return e.args.some((a) => evaluateApplicability(a, selected));
  }
}

export function featuresIn(e: ApplicabilityExpr, out = new Set<string>()): Set<string> {
  if (e.op === 'feature') out.add(e.key);
  else if (e.op === 'not') featuresIn(e.arg, out);
  else if (e.op === 'and' || e.op === 'or') e.args.forEach((a) => featuresIn(a, out));
  return out;
}

/** Does a rule (null/empty = always) include this selection? Unparseable rules include nothing. */
export function applies(rule: string | null | undefined, selected: ReadonlySet<string>): boolean {
  if (!rule || !rule.trim()) return true;
  try {
    return evaluateApplicability(parseApplicability(rule), selected);
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ feature model

export interface FeatureNode {
  key: string;
  parentKey: string | null;
  kind: FeatureKind;
  retired: boolean;
}

/** Add what a selection implies: every selected feature's ancestors, and mandatory children of selected features (and of the root). */
export function completeSelection(model: FeatureNode[], selected: Iterable<string>): string[] {
  const byKey = new Map(model.map((f) => [f.key, f]));
  const out = new Set<string>();
  const add = (k: string) => {
    if (out.has(k)) return;
    out.add(k);
    const f = byKey.get(k);
    if (f?.parentKey) add(f.parentKey);
    for (const c of model) if (c.parentKey === k && c.kind === 'mandatory' && !c.retired) add(c.key);
  };
  for (const f of model) if (!f.parentKey && f.kind === 'mandatory' && !f.retired) add(f.key);
  for (const k of selected) add(k);
  return [...out].sort();
}

/** Check a (completed) selection against the model's group rules. */
export function checkSelection(model: FeatureNode[], selected: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const byKey = new Map(model.map((f) => [f.key, f]));
  for (const k of selected) {
    const f = byKey.get(k);
    if (!f) problems.push(`unknown feature ${k}`);
    else if (f.retired) problems.push(`feature ${k} is retired`);
    else if (f.parentKey && !selected.has(f.parentKey)) problems.push(`${k} needs its parent ${f.parentKey}`);
  }
  const parents = [null, ...model.map((f) => f.key)];
  for (const p of parents) {
    if (p !== null && !selected.has(p)) continue;
    const kids = model.filter((f) => f.parentKey === p && !f.retired);
    for (const m of kids.filter((f) => f.kind === 'mandatory')) if (!selected.has(m.key)) problems.push(`${m.key} is mandatory${p ? ` under ${p}` : ''}`);
    const alt = kids.filter((f) => f.kind === 'alternative');
    const altSel = alt.filter((f) => selected.has(f.key));
    if (alt.length && altSel.length !== 1) problems.push(`choose exactly one of ${alt.map((f) => f.key).join(', ')}${p ? ` under ${p}` : ''} (${altSel.length} chosen)`);
    const or = kids.filter((f) => f.kind === 'or');
    if (or.length && !or.some((f) => selected.has(f.key))) problems.push(`choose at least one of ${or.map((f) => f.key).join(', ')}${p ? ` under ${p}` : ''}`);
  }
  return problems;
}
