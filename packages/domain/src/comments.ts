import { z } from 'zod';

/** What a comment thread can be attached to. */
export const COMMENT_ENTITY_TYPES = ['artifact', 'document', 'baseline', 'review_package'] as const;
export const CommentEntityTypeSchema = z.enum(COMMENT_ENTITY_TYPES);
export type CommentEntityType = z.infer<typeof CommentEntityTypeSchema>;

export const CreateCommentSchema = z
  .object({
    entityType: CommentEntityTypeSchema,
    entityId: z.string().uuid(),
    parentCommentId: z.string().uuid().nullable().optional(),
    body: z.string().trim().min(1).max(10_000),
  })
  .strict();
export type CreateCommentInput = z.infer<typeof CreateCommentSchema>;

export interface CommentView {
  id: string;
  entityType: CommentEntityType;
  entityId: string;
  parentCommentId: string | null;
  body: string;
  resolvedAt: string | null;
  resolvedBy: { id: string; username: string } | null;
  createdAt: string;
  createdBy: { id: string; username: string; displayName: string | null; email: string | null };
  deletedAt: string | null;
}
