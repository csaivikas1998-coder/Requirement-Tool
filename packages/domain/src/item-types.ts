import { z } from 'zod';

/** Custom attribute data types supported in Phase 1. */
export const ATTRIBUTE_TYPES = ['string', 'text', 'integer', 'number', 'boolean', 'date', 'enum', 'multi_enum'] as const;
export const AttributeTypeSchema = z.enum(ATTRIBUTE_TYPES);
export type AttributeType = z.infer<typeof AttributeTypeSchema>;

export const AttributeKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,62}$/, 'attribute keys are lower_snake_case, starting with a letter');

export const AttributeDefinitionSchema = z
  .object({
    key: AttributeKeySchema,
    label: z.string().min(1).max(120),
    type: AttributeTypeSchema,
    description: z.string().max(2000).optional(),
    required: z.boolean().default(false),
    /** Allowed values for enum / multi_enum. Options can be added later, never removed. */
    options: z.array(z.string().min(1).max(120)).max(500).optional(),
    /** Semantic attributes are part of the content hash and will trigger suspect links (Phase 2). */
    semantic: z.boolean().default(true),
    /** Retired attributes keep their history but are no longer offered or required. */
    retired: z.boolean().default(false),
  })
  .strict()
  .superRefine((def, ctx) => {
    const needsOptions = def.type === 'enum' || def.type === 'multi_enum';
    if (needsOptions && (!def.options || def.options.length === 0)) {
      ctx.addIssue({ code: 'custom', message: `${def.key}: ${def.type} needs at least one option`, path: ['options'] });
    }
    if (!needsOptions && def.options) {
      ctx.addIssue({ code: 'custom', message: `${def.key}: options are only allowed on enum types`, path: ['options'] });
    }
    if (def.options && new Set(def.options).size !== def.options.length) {
      ctx.addIssue({ code: 'custom', message: `${def.key}: duplicate options`, path: ['options'] });
    }
  });
export type AttributeDefinition = z.infer<typeof AttributeDefinitionSchema>;
export type AttributeDefinitionInput = z.input<typeof AttributeDefinitionSchema>;

export const PRESENTATIONS = ['heading', 'text', 'requirement'] as const;
export const PresentationSchema = z.enum(PRESENTATIONS);
export type Presentation = z.infer<typeof PresentationSchema>;

export const ItemTypeKeySchema = z.string().regex(/^[A-Z][A-Za-z0-9]{0,39}$/, 'item type keys are PascalCase');
export const KeyPrefixSchema = z.string().regex(/^[A-Z][A-Z0-9]{0,7}$/, 'prefixes are 1-8 upper-case letters/digits');
export const StatusNameSchema = z.string().min(1).max(40);

/** Section 4.3: what an electronic signature attests to when a workflow transition requires one. */
export const SIGNATURE_MEANINGS = ['Reviewed', 'Approved', 'Verified'] as const;
export const SignatureMeaningSchema = z.enum(SIGNATURE_MEANINGS);
export type SignatureMeaning = z.infer<typeof SignatureMeaningSchema>;

/** One edge of the configurable workflow state machine. */
export const StatusTransitionSchema = z.object({ from: StatusNameSchema, to: StatusNameSchema }).strict();
export type StatusTransition = z.infer<typeof StatusTransitionSchema>;

/**
 * Guard conditions checked when an artifact enters a status, in addition to the
 * `lockedStatuses` edit permission. All configured conditions must hold.
 */
export const StatusEntryRuleSchema = z
  .object({
    /** Title and body must be non-empty (an "empty" artifact cannot be approved). */
    requireMandatoryAttributes: z.boolean().default(false),
    /** The artifact may not have any unresolved (suspect) incoming or outgoing link. */
    requireNoSuspectLinks: z.boolean().default(false),
    /** An Electronic Signature with this meaning must accompany the transition. */
    requireSignature: SignatureMeaningSchema.optional(),
  })
  .strict();
export type StatusEntryRule = z.infer<typeof StatusEntryRuleSchema>;

/** The mutable part of an item type. Key and prefix are fixed at creation. */
export const ItemTypeDefinitionSchema = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().max(2000).optional(),
    presentation: PresentationSchema,
    attributes: z.array(AttributeDefinitionSchema).max(200).default([]),
    statuses: z.array(StatusNameSchema).min(1).max(50),
    initialStatus: StatusNameSchema,
    /** Artifacts in these statuses can only be edited by users with artifact.edit_locked. */
    lockedStatuses: z.array(StatusNameSchema).default([]),
    /**
     * The allowed edges of the workflow state machine. Empty (the default) means
     * any status may move to any other status, preserving Phase 1/2 behaviour.
     */
    transitions: z.array(StatusTransitionSchema).max(400).default([]),
    /** Guard conditions per destination status. A status with no entry here has none. */
    entryRules: z.record(StatusNameSchema, StatusEntryRuleSchema).default({}),
  })
  .strict()
  .superRefine((def, ctx) => {
    const keys = def.attributes.map((a) => a.key);
    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', message: 'duplicate attribute keys', path: ['attributes'] });
    if (new Set(def.statuses).size !== def.statuses.length) ctx.addIssue({ code: 'custom', message: 'duplicate statuses', path: ['statuses'] });
    if (!def.statuses.includes(def.initialStatus)) ctx.addIssue({ code: 'custom', message: 'initialStatus must be one of statuses', path: ['initialStatus'] });
    for (const s of def.lockedStatuses) {
      if (!def.statuses.includes(s)) ctx.addIssue({ code: 'custom', message: `locked status ${s} is not a status`, path: ['lockedStatuses'] });
    }
    for (const t of def.transitions) {
      if (!def.statuses.includes(t.from)) ctx.addIssue({ code: 'custom', message: `transition "from" ${t.from} is not a status`, path: ['transitions'] });
      if (!def.statuses.includes(t.to)) ctx.addIssue({ code: 'custom', message: `transition "to" ${t.to} is not a status`, path: ['transitions'] });
    }
    for (const s of Object.keys(def.entryRules)) {
      if (!def.statuses.includes(s)) ctx.addIssue({ code: 'custom', message: `entry rule for ${s} is not a status`, path: ['entryRules'] });
    }
  });
export type ItemTypeDefinition = z.infer<typeof ItemTypeDefinitionSchema>;
export type ItemTypeDefinitionInput = z.input<typeof ItemTypeDefinitionSchema>;

/**
 * Is `from -> to` an allowed move of the configurable state machine? An item type
 * with no configured edges (the Phase 1/2 default) allows any status to any other.
 */
export function checkTransition(def: ItemTypeDefinition, from: string, to: string): string | null {
  if (from === to) return null;
  if (def.transitions.length > 0 && !def.transitions.some((t) => t.from === from && t.to === to)) {
    return `no configured transition from "${from}" to "${to}"`;
  }
  return null;
}

export const CreateItemTypeSchema = z
  .object({ key: ItemTypeKeySchema, prefix: KeyPrefixSchema, definition: ItemTypeDefinitionSchema })
  .strict();
export type CreateItemTypeInput = z.input<typeof CreateItemTypeSchema>;

/**
 * Schema evolution rule: definitions only grow.
 * Existing attributes keep their key and type, enum options are never removed,
 * and statuses that may be in use are never removed. This keeps every historical
 * artifact version valid against the latest schema.
 */
export function checkItemTypeEvolution(prev: ItemTypeDefinition, next: ItemTypeDefinition): string[] {
  const problems: string[] = [];
  const nextAttrs = new Map(next.attributes.map((a) => [a.key, a]));
  for (const old of prev.attributes) {
    const now = nextAttrs.get(old.key);
    if (!now) {
      problems.push(`attribute ${old.key} cannot be removed (retire it instead)`);
      continue;
    }
    if (now.type !== old.type) problems.push(`attribute ${old.key} cannot change type from ${old.type} to ${now.type}`);
    for (const opt of old.options ?? []) {
      if (!(now.options ?? []).includes(opt)) problems.push(`attribute ${old.key} cannot drop option "${opt}"`);
    }
  }
  for (const s of prev.statuses) {
    if (!next.statuses.includes(s)) problems.push(`status ${s} cannot be removed`);
  }
  return problems;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function valueSchema(def: AttributeDefinition): z.ZodTypeAny {
  switch (def.type) {
    case 'string':
      return z.string().max(1000);
    case 'text':
      return z.string().max(100_000);
    case 'integer':
      return z.number().int().safe();
    case 'number':
      return z.number().finite();
    case 'boolean':
      return z.boolean();
    case 'date':
      return z.string().regex(DATE_RE, 'expected YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(s)), 'invalid date');
    case 'enum':
      return z.enum(def.options as [string, ...string[]]);
    case 'multi_enum':
      return z
        .array(z.enum(def.options as [string, ...string[]]))
        .refine((v) => new Set(v).size === v.length, 'duplicate values');
  }
}

export interface AttributeValidationResult {
  ok: boolean;
  value: Record<string, unknown>;
  errors: string[];
}

/**
 * Validate custom attribute values against an item type.
 * Unknown keys are rejected (nothing is silently dropped); `null` clears a value.
 * `previous` lets retired attributes keep their existing value but not change it.
 */
export function validateAttributes(
  def: ItemTypeDefinition,
  values: Record<string, unknown>,
  previous: Record<string, unknown> = {},
): AttributeValidationResult {
  const errors: string[] = [];
  const out: Record<string, unknown> = {};
  const byKey = new Map(def.attributes.map((a) => [a.key, a]));
  for (const [key, raw] of Object.entries(values)) {
    const attr = byKey.get(key);
    if (!attr) {
      errors.push(`unknown attribute "${key}"`);
      continue;
    }
    if (raw === null || raw === undefined) continue;
    if (attr.retired && JSON.stringify(previous[key]) !== JSON.stringify(raw)) {
      errors.push(`attribute "${key}" is retired and cannot be changed`);
      continue;
    }
    const parsed = valueSchema(attr).safeParse(raw);
    if (!parsed.success) {
      errors.push(`attribute "${key}": ${parsed.error.issues.map((i) => i.message).join('; ')}`);
      continue;
    }
    out[key] = parsed.data;
  }
  for (const attr of def.attributes) {
    if (attr.required && !attr.retired) {
      const v = out[attr.key];
      if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) errors.push(`attribute "${attr.key}" is required`);
    }
  }
  return { ok: errors.length === 0, value: out, errors };
}

export function semanticAttributeKeys(def: ItemTypeDefinition): string[] {
  return def.attributes.filter((a) => a.semantic).map((a) => a.key);
}

/** Verification results used by the traceability roll-up until Phase 4 brings test runs. */
export const VERIFICATION_RESULTS = ['Pass', 'Fail', 'Not Run'] as const;
export type VerificationResult = (typeof VERIFICATION_RESULTS)[number];

/** Test case result attribute. Not semantic: recording a result never makes links suspect. */
export const RESULT_ATTRIBUTE: AttributeDefinitionInput = {
  key: 'result',
  label: 'Result',
  type: 'enum',
  options: [...VERIFICATION_RESULTS],
  semantic: false,
  description: 'Latest verification result. Rolled up in the traceability coverage view.',
};

const REQ_STATUSES = ['Draft', 'In Review', 'Approved', 'Implemented', 'Verified', 'Deprecated'];

/**
 * Default workflow for requirement-like item types: Draft and In Review move
 * freely in either direction; Approved needs a complete, non-suspect artifact and
 * an Approved signature; Verified needs a Verified signature. Reworking a decision
 * (Approved/Implemented/Verified back to Draft) stays open to an admin.
 */
const REQ_TRANSITIONS: StatusTransition[] = [
  { from: 'Draft', to: 'In Review' },
  { from: 'In Review', to: 'Draft' },
  { from: 'In Review', to: 'Approved' },
  { from: 'Approved', to: 'Draft' },
  { from: 'Approved', to: 'Implemented' },
  { from: 'Implemented', to: 'Verified' },
  { from: 'Implemented', to: 'Draft' },
  { from: 'Verified', to: 'Draft' },
  { from: 'Draft', to: 'Deprecated' },
  { from: 'Approved', to: 'Deprecated' },
  { from: 'Verified', to: 'Deprecated' },
];
const REQ_ENTRY_RULES: Record<string, StatusEntryRule> = {
  Approved: { requireMandatoryAttributes: true, requireNoSuspectLinks: true, requireSignature: 'Approved' },
  Verified: { requireMandatoryAttributes: false, requireNoSuspectLinks: false, requireSignature: 'Verified' },
};

/** Item types every new project starts with. Projects can add their own. */
export const DEFAULT_ITEM_TYPES: CreateItemTypeInput[] = [
  {
    key: 'Heading',
    prefix: 'HDG',
    definition: { name: 'Heading', presentation: 'heading', statuses: ['Active'], initialStatus: 'Active', attributes: [] },
  },
  {
    key: 'Information',
    prefix: 'INF',
    definition: { name: 'Information', presentation: 'text', statuses: ['Active'], initialStatus: 'Active', attributes: [] },
  },
  {
    key: 'StakeholderReq',
    prefix: 'STK',
    definition: {
      name: 'Stakeholder Requirement',
      presentation: 'requirement',
      statuses: REQ_STATUSES,
      initialStatus: 'Draft',
      lockedStatuses: ['Approved'],
      transitions: REQ_TRANSITIONS,
      entryRules: REQ_ENTRY_RULES,
      attributes: [{ key: 'source', label: 'Source', type: 'string', semantic: false }],
    },
  },
  {
    key: 'SystemReq',
    prefix: 'SYS',
    definition: {
      name: 'System Requirement',
      presentation: 'requirement',
      statuses: REQ_STATUSES,
      initialStatus: 'Draft',
      lockedStatuses: ['Approved'],
      transitions: REQ_TRANSITIONS,
      entryRules: REQ_ENTRY_RULES,
      attributes: [
        { key: 'verification_method', label: 'Verification method', type: 'enum', options: ['Test', 'Analysis', 'Inspection', 'Demonstration'] },
        { key: 'safety_relevant', label: 'Safety relevant', type: 'boolean' },
      ],
    },
  },
  {
    key: 'SoftwareReq',
    prefix: 'SW',
    definition: {
      name: 'Software Requirement',
      presentation: 'requirement',
      statuses: REQ_STATUSES,
      initialStatus: 'Draft',
      lockedStatuses: ['Approved'],
      transitions: REQ_TRANSITIONS,
      entryRules: REQ_ENTRY_RULES,
      attributes: [
        { key: 'verification_method', label: 'Verification method', type: 'enum', options: ['Test', 'Analysis', 'Inspection', 'Demonstration'] },
        { key: 'asil', label: 'ASIL', type: 'enum', options: ['QM', 'A', 'B', 'C', 'D'] },
      ],
    },
  },
  {
    key: 'TestCase',
    prefix: 'TC',
    definition: {
      name: 'Test Case',
      presentation: 'requirement',
      statuses: ['Draft', 'In Review', 'Approved', 'Deprecated'],
      initialStatus: 'Draft',
      lockedStatuses: ['Approved'],
      transitions: [
        { from: 'Draft', to: 'In Review' },
        { from: 'In Review', to: 'Draft' },
        { from: 'In Review', to: 'Approved' },
        { from: 'Approved', to: 'Draft' },
        { from: 'Draft', to: 'Deprecated' },
        { from: 'Approved', to: 'Deprecated' },
      ],
      entryRules: { Approved: { requireMandatoryAttributes: true, requireNoSuspectLinks: true, requireSignature: 'Approved' } },
      attributes: [
        { key: 'test_level', label: 'Test level', type: 'enum', options: ['Unit', 'Integration', 'System', 'Acceptance'] },
        RESULT_ATTRIBUTE,
      ],
    },
  },
  {
    key: 'Risk',
    prefix: 'RSK',
    definition: {
      name: 'Risk',
      presentation: 'requirement',
      statuses: ['Identified', 'Assessed', 'Mitigated', 'Accepted', 'Closed'],
      initialStatus: 'Identified',
      attributes: [
        { key: 'severity', label: 'Severity', type: 'integer' },
        { key: 'probability', label: 'Probability', type: 'integer' },
      ],
    },
  },
  {
    key: 'ChangeRequest',
    prefix: 'CR',
    definition: {
      name: 'Change Request',
      presentation: 'requirement',
      statuses: ['Open', 'Accepted', 'Rejected', 'Done'],
      initialStatus: 'Open',
      attributes: [],
    },
  },
];
