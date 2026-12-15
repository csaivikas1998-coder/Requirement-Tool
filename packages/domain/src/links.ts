import { z } from 'zod';
import { ArtifactKeySchema, ReasonSchema } from './api';
import { ItemTypeKeySchema } from './item-types';

/**
 * Traceability links. A link reads "source <name> target" (SW-0001 satisfies
 * SYS-0001) and the target is always the upstream end, so "downstream of X"
 * means the items that link to X.
 */

export const LinkTypeKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'link type keys are lower_snake_case');

export const LinkTypeDefinitionSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    reverseName: z.string().trim().min(1).max(80),
    description: z.string().max(2000).nullable().optional(),
    /** Flag the link suspect when the source's content changes. */
    suspectOnSourceChange: z.boolean().default(true),
    /** Flag the link suspect when the target's (upstream) content changes. */
    suspectOnTargetChange: z.boolean().default(true),
  })
  .strict();
export type LinkTypeDefinition = z.infer<typeof LinkTypeDefinitionSchema>;

export const CreateLinkTypeSchema = LinkTypeDefinitionSchema.extend({ key: LinkTypeKeySchema }).strict();
export type CreateLinkTypeInput = z.input<typeof CreateLinkTypeSchema>;

export const UpdateLinkTypeSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    reverseName: z.string().trim().min(1).max(80).optional(),
    description: z.string().max(2000).nullable().optional(),
    suspectOnSourceChange: z.boolean().optional(),
    suspectOnTargetChange: z.boolean().optional(),
    retired: z.boolean().optional(),
    reason: ReasonSchema.optional(),
  })
  .strict();
export type UpdateLinkTypeInput = z.infer<typeof UpdateLinkTypeSchema>;

/** Link types every project starts with (spec section 3.1.4). */
export const DEFAULT_LINK_TYPES: CreateLinkTypeInput[] = [
  { key: 'satisfies', name: 'satisfies', reverseName: 'satisfied by', description: 'A lower-level requirement satisfies a higher-level one.' },
  { key: 'derives_from', name: 'derives from', reverseName: 'derived to', description: 'A requirement is derived from another.' },
  { key: 'verifies', name: 'verifies', reverseName: 'verified by', description: 'A test case verifies a requirement.' },
  { key: 'mitigates', name: 'mitigates', reverseName: 'mitigated by', description: 'A requirement mitigates a risk.' },
  { key: 'implements', name: 'implements', reverseName: 'implemented by', description: 'A design or software item implements a requirement.' },
];

export const CreateLinkSchema = z
  .object({
    linkType: LinkTypeKeySchema,
    sourceKey: ArtifactKeySchema,
    targetKey: ArtifactKeySchema,
    reason: ReasonSchema.optional(),
  })
  .strict()
  .refine((v) => v.sourceKey !== v.targetKey, 'an item cannot link to itself');
export type CreateLinkInput = z.infer<typeof CreateLinkSchema>;

export const ClearSuspectSchema = z.object({ rationale: ReasonSchema }).strict();

export const IMPACT_DIRECTIONS = ['downstream', 'upstream', 'both'] as const;
export type ImpactDirection = (typeof IMPACT_DIRECTIONS)[number];
export const IMPACT_MAX_DEPTH = 20;
export const IMPACT_DEFAULT_DEPTH = 5;
export const IMPACT_MAX_PATHS = 5000;

export const ImpactQuerySchema = z.object({
  direction: z.enum(IMPACT_DIRECTIONS).default('downstream'),
  depth: z.coerce.number().int().min(1).max(IMPACT_MAX_DEPTH).default(IMPACT_DEFAULT_DEPTH),
  linkTypes: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined)),
});

export const DEFAULT_TRACE_CHAIN = ['StakeholderReq', 'SystemReq', 'SoftwareReq', 'TestCase'];

const typeList = z
  .string()
  .optional()
  .transform((s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined))
  .pipe(z.array(ItemTypeKeySchema).optional());

export const CoverageQuerySchema = z.object({
  chain: typeList.refine((c) => !c || (c.length >= 2 && c.length <= 8 && new Set(c).size === c.length), 'chain needs 2-8 distinct item types'),
  linkTypes: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined)),
  resultAttribute: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/).default('result'),
});

export const MatrixQuerySchema = z.object({
  rows: ItemTypeKeySchema,
  cols: ItemTypeKeySchema,
  linkTypes: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined)),
});

export const CreateBaselineSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000).optional(),
    /** Phase 4: baseline only what this variant includes. */
    variantId: z.string().uuid().optional(),
  })
  .strict();
export type CreateBaselineInput = z.infer<typeof CreateBaselineSchema>;

// ------------------------------------------------------------------ views

/** Minimal artifact identity shown in link lists, impact trees and matrices. */
export interface ArtifactRef {
  id: string;
  key: string;
  title: string;
  itemType: string;
  status: string;
  versionNumber: number;
  deleted: boolean;
}

export interface LinkTypeView {
  id: string;
  key: string;
  name: string;
  reverseName: string;
  description: string | null;
  suspectOnSourceChange: boolean;
  suspectOnTargetChange: boolean;
  retired: boolean;
  versionNumber: number;
}

export interface LinkView {
  id: string;
  linkType: string;
  name: string;
  reverseName: string;
  source: ArtifactRef;
  target: ArtifactRef;
  /** Versions as of creation or last review, and whether each end has changed since. */
  sourceTrackedVersion: number;
  targetTrackedVersion: number;
  sourceChanged: boolean;
  targetChanged: boolean;
  isSuspect: boolean;
  suspectSince: string | null;
  versionNumber: number;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ArtifactLinksView {
  /** This artifact is the source (it depends on the target, upstream). */
  outgoing: LinkView[];
  /** This artifact is the target (the source depends on it, downstream). */
  incoming: LinkView[];
}

export interface ImpactEdge {
  linkId: string;
  linkType: string;
  sourceKey: string;
  targetKey: string;
  isSuspect: boolean;
}

export interface ImpactNode {
  artifact: ArtifactRef;
  direction: 'downstream' | 'upstream';
  /** Smallest number of hops from the root. */
  depth: number;
  /** Keys from the root to this item along the first shortest path found. */
  path: string[];
  /** Link that brought the walk to this item on that path. */
  via: ImpactEdge;
}

export interface ImpactView {
  root: ArtifactRef;
  direction: ImpactDirection;
  maxDepth: number;
  nodes: ImpactNode[];
  edges: ImpactEdge[];
  /** Each cycle as the key path that closes it, e.g. [A, B, C, A]. */
  cycles: { direction: 'downstream' | 'upstream'; path: string[] }[];
  truncated: boolean;
}

export type RollupResult = 'Pass' | 'Fail' | 'Not Run' | 'No tests';

export interface CoverageTrace {
  key: string;
  linkId: string;
  linkType: string;
  isSuspect: boolean;
}

export interface CoverageItem {
  artifact: ArtifactRef;
  upstream: CoverageTrace[];
  downstream: CoverageTrace[];
  /** Has at least one downstream item in the next level (null on the last level). */
  covered: boolean | null;
  /** Has no upstream item in the previous level (null on the first level). */
  orphan: boolean | null;
  verification: RollupResult;
}

export interface CoverageLevel {
  itemType: string;
  name: string;
  items: CoverageItem[];
  totals: { items: number; covered: number; uncovered: number; orphans: number; suspectLinks: number; pass: number; fail: number; notRun: number; noTests: number };
}

export interface CoverageView {
  chain: string[];
  linkTypes: string[] | null;
  resultAttribute: string;
  /** True when the last level's item type has the result attribute. */
  resultAttributeDefined: boolean;
  levels: CoverageLevel[];
}

export interface MatrixCell {
  rowKey: string;
  colKey: string;
  links: { linkId: string; linkType: string; direction: 'row→col' | 'col→row'; isSuspect: boolean }[];
}

export interface MatrixView {
  rowType: string;
  colType: string;
  rows: ArtifactRef[];
  cols: ArtifactRef[];
  cells: MatrixCell[];
  totals: { rowsCovered: number; colsCovered: number; suspect: number };
}

export interface BaselineView {
  id: string;
  documentId: string;
  name: string;
  description: string | null;
  documentTitle: string;
  documentVersionNumber: number;
  nodeCount: number;
  linkCount: number;
  snapshotHash: string;
  createdAt: string;
  createdBy: string;
  /** Phase 4: the variant this baseline was taken for, with the feature selection frozen at that time. */
  variant: { id: string; name: string; features: string[] } | null;
}

export interface BaselineVerifyView {
  ok: boolean;
  storedHash: string;
  recomputedHash: string;
}
