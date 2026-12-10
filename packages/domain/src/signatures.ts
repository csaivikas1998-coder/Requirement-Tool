import { z } from 'zod';
import { SignatureMeaningSchema } from './item-types';

/**
 * Section 4.3: an Electronic Signature attests that its signer, re-authenticated
 * at the time, gave `meaning` (Reviewed / Approved / Verified) to one exact,
 * immutable artifact: a version, a baseline, a baseline set, or a review package.
 * Signatures are created, never edited or deleted (see migration 0004).
 */
export const SIGNABLE_ENTITY_TYPES = ['artifact_version', 'baseline', 'baseline_set', 'review_package'] as const;
export const SignableEntityTypeSchema = z.enum(SIGNABLE_ENTITY_TYPES);
export type SignableEntityType = z.infer<typeof SignableEntityTypeSchema>;

/**
 * What the caller presents to sign: a one-time reauth token minted by
 * `POST /auth/reauth` (the "signed token challenge" / re-authentication step),
 * consumed exactly once, plus the meaning being attested and an optional comment.
 */
export const SignatureRequestSchema = z
  .object({
    reauthToken: z.string().min(16).max(200),
    meaning: SignatureMeaningSchema,
    comment: z.string().max(2000).optional(),
  })
  .strict();
export type SignatureRequestInput = z.infer<typeof SignatureRequestSchema>;

export interface SignatureView {
  id: string;
  meaning: string;
  entityType: SignableEntityType;
  entityId: string;
  /** The content/snapshot hash of the exact thing signed, bound at signing time. */
  entityHash: string;
  signedAt: string;
  signer: { id: string; username: string; displayName: string | null; email: string | null };
  reauthMethod: string;
  comment: string | null;
}
