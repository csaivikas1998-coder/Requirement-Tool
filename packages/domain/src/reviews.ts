import { z } from 'zod';
import { ReasonSchema } from './api';

/**
 * Section 4.3: a Review Package bundles one or more documents (optionally pinned
 * to a Baseline Set for a frozen, reproducible review) and a list of reviewers.
 * Each reviewer responds once; approving requires an Electronic Signature
 * (meaning "Reviewed"). The package closes once every reviewer has approved.
 */
export const CreateReviewPackageSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000).optional(),
    documentIds: z.array(z.string().uuid()).max(100).default([]),
    baselineSetId: z.string().uuid().nullable().optional(),
    reviewerUsernames: z.array(z.string().min(1).max(60)).min(1).max(100),
    dueAt: z.string().datetime().nullable().optional(),
  })
  .strict();
export type CreateReviewPackageInput = z.infer<typeof CreateReviewPackageSchema>;

export const REVIEW_DECISIONS = ['approved', 'changes_requested'] as const;
export const ReviewDecisionSchema = z.enum(REVIEW_DECISIONS);
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

export const RespondReviewSchema = z
  .object({
    decision: ReviewDecisionSchema,
    comment: z.string().max(5000).optional(),
    /** Required when decision is "approved": the sign-off. */
    reauthToken: z.string().min(16).max(200).optional(),
  })
  .strict()
  .refine((v) => v.decision !== 'approved' || !!v.reauthToken, 'approving a review requires a signature (reauthToken)');
export type RespondReviewInput = z.infer<typeof RespondReviewSchema>;

export const CloseReviewPackageSchema = z.object({ reason: ReasonSchema.optional() }).strict();

export interface ReviewerStatusView {
  user: { id: string; username: string; displayName: string | null };
  status: 'pending' | 'approved' | 'changes_requested';
  comment: string | null;
  respondedAt: string | null;
  signatureId: string | null;
}

export interface ReviewPackageView {
  id: string;
  name: string;
  description: string | null;
  documents: { id: string; title: string }[];
  baselineSet: { id: string; name: string } | null;
  status: 'open' | 'closed';
  dueAt: string | null;
  reviewers: ReviewerStatusView[];
  createdAt: string;
  createdBy: { id: string; username: string };
  closedAt: string | null;
}
