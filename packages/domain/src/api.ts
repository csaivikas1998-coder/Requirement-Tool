import { z } from 'zod';
import { RichTextDocSchema } from './content';
import { ItemTypeDefinitionSchema, ItemTypeKeySchema } from './item-types';
import { RoleSchema } from './rbac';
import { SignatureRequestSchema } from './signatures';

/** API contracts (request bodies) shared by the API and the web app. */

export const ProjectKeySchema = z.string().regex(/^[A-Z][A-Z0-9]{1,15}$/, 'project keys are 2-16 upper-case letters/digits');
/**
 * `SYS` + 3 -> `SYS-0003`. Numbers are per project and per prefix, start at 1, and
 * never go back: a deleted item keeps its number and nothing is renumbered.
 */
export function formatArtifactKey(prefix: string, n: number): string {
  return `${prefix}-${String(n).padStart(4, '0')}`;
}

export const RenumberArtifactSchema = z
  .object({
    newKey: z.string().regex(/^[A-Z][A-Z0-9]{0,7}-\d{4,}$/, 'IDs look like SYS-0042'),
    reason: z.string().trim().min(1).max(2000),
  })
  .strict();
export type RenumberArtifactInput = z.infer<typeof RenumberArtifactSchema>;

export const ArtifactKeySchema = z.string().regex(/^[A-Z][A-Z0-9]{0,7}-\d{4,}$/, 'artifact keys look like SYS-0042');

export const PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export const PrioritySchema = z.enum(PRIORITIES);
export type Priority = z.infer<typeof PrioritySchema>;

export const ReasonSchema = z.string().trim().min(1).max(2000);

export const CreateProjectSchema = z
  .object({
    key: ProjectKeySchema,
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000).optional(),
  })
  .strict();
export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;

export const UpdateProjectSchema = z
  .object({ name: z.string().trim().min(1).max(200).optional(), description: z.string().max(5000).nullable().optional() })
  .strict();

export const SetMemberSchema = z.object({ role: RoleSchema, reason: ReasonSchema.optional() }).strict();

export const UpdateItemTypeSchema = z.object({ definition: ItemTypeDefinitionSchema, reason: ReasonSchema.optional() }).strict();

export const CreateArtifactSchema = z
  .object({
    itemType: ItemTypeKeySchema,
    title: z.string().trim().min(1).max(500),
    content: RichTextDocSchema.optional(),
    status: z.string().optional(),
    priority: PrioritySchema.nullable().optional(),
    attributes: z.record(z.unknown()).optional(),
    /** Phase 4 variants: rule over feature keys, e.g. "ACC AND NOT Trailer". Empty/null = every variant. */
    applicability: z.string().max(1000).nullable().optional(),
  })
  .strict();
export type CreateArtifactInput = z.infer<typeof CreateArtifactSchema>;

/**
 * Partial update. Omitted fields keep their value; attributes are merged (null clears one).
 * `signature` is required when the destination status's workflow entry rule asks for one
 * (Section 4.3): it carries the reauth token from `POST /auth/reauth` and the meaning attested.
 */
export const UpdateArtifactSchema = z
  .object({
    title: z.string().trim().min(1).max(500).optional(),
    content: RichTextDocSchema.optional(),
    status: z.string().optional(),
    priority: PrioritySchema.nullable().optional(),
    attributes: z.record(z.unknown()).optional(),
    applicability: z.string().max(1000).nullable().optional(),
    reason: ReasonSchema.optional(),
    signature: SignatureRequestSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).some((k) => k !== 'reason' && k !== 'signature'), 'nothing to update');
export type UpdateArtifactInput = z.infer<typeof UpdateArtifactSchema>;

/**
 * Several edits applied together (grid fill and paste). All of them succeed or
 * none does; each changed item still gets its own version and audit entry.
 */
export const BATCH_UPDATE_MAX = 500;
export const BatchUpdateArtifactsSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            key: ArtifactKeySchema,
            /** The version the client saw (the same check as If-Match). */
            version: z.number().int().min(1),
            patch: z
              .object({
                title: z.string().trim().min(1).max(500).optional(),
                status: z.string().optional(),
                priority: PrioritySchema.nullable().optional(),
                attributes: z.record(z.unknown()).optional(),
                applicability: z.string().max(1000).nullable().optional(),
              })
              .strict()
              .refine((v) => Object.keys(v).length > 0, 'nothing to update'),
          })
          .strict(),
      )
      .min(1)
      .max(BATCH_UPDATE_MAX)
      .refine((items) => new Set(items.map((i) => i.key)).size === items.length, 'each item may appear only once'),
    reason: ReasonSchema.optional(),
  })
  .strict();
export type BatchUpdateArtifactsInput = z.infer<typeof BatchUpdateArtifactsSchema>;

export const DeleteSchema = z.object({ reason: ReasonSchema }).strict();

export const CreateDocumentSchema = z
  .object({ title: z.string().trim().min(1).max(300), description: z.string().max(5000).optional() })
  .strict();
export const UpdateDocumentSchema = z
  .object({ title: z.string().trim().min(1).max(300).optional(), description: z.string().max(5000).nullable().optional() })
  .strict();

/** Where to put a node: under `parentNodeId` (null = top level), after `afterNodeId` (null = first). */
export const PlacementSchema = z
  .object({ parentNodeId: z.string().uuid().nullable(), afterNodeId: z.string().uuid().nullable() })
  .strict();
export type Placement = z.infer<typeof PlacementSchema>;

/** Add a node: either a new artifact (`create`) or a reference to an existing one (`artifactKey`). */
export const AddNodeSchema = z
  .object({
    placement: PlacementSchema,
    create: CreateArtifactSchema.optional(),
    artifactKey: ArtifactKeySchema.optional(),
  })
  .strict()
  .refine((v) => (v.create ? 1 : 0) + (v.artifactKey ? 1 : 0) === 1, 'give exactly one of create or artifactKey');
export type AddNodeInput = z.infer<typeof AddNodeSchema>;

export const MoveNodeSchema = z.object({ placement: PlacementSchema }).strict();

export const RemoveNodeSchema = z
  .object({ reason: ReasonSchema, deleteArtifacts: z.boolean().default(false) })
  .strict();
