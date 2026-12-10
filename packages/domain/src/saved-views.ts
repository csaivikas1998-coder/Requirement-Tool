import { z } from 'zod';
import { validateQuery } from './query-language';

export const VIEW_VISIBILITIES = ['private', 'project'] as const;
export const ViewVisibilitySchema = z.enum(VIEW_VISIBILITIES);
export type ViewVisibility = z.infer<typeof ViewVisibilitySchema>;

export const QueryTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .refine((q) => validateQuery(q).ok, (q) => ({ message: validateQuery(q).error ?? 'invalid query' }));

export const CreateSavedViewSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    /** A Grid View is scoped to one document; omit for a project-wide view (All artifacts / search). */
    documentId: z.string().uuid().nullable().optional(),
    visibility: ViewVisibilitySchema.default('private'),
    query: QueryTextSchema,
    columns: z.array(z.string().min(1).max(100)).max(50).optional(),
  })
  .strict();
export type CreateSavedViewInput = z.infer<typeof CreateSavedViewSchema>;

export const UpdateSavedViewSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    visibility: ViewVisibilitySchema.optional(),
    query: QueryTextSchema.optional(),
    columns: z.array(z.string().min(1).max(100)).max(50).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');
export type UpdateSavedViewInput = z.infer<typeof UpdateSavedViewSchema>;

export interface SavedViewView {
  id: string;
  name: string;
  documentId: string | null;
  visibility: ViewVisibility;
  query: string;
  columns: string[] | null;
  owner: { id: string; username: string };
  mine: boolean;
  versionNumber: number;
  createdAt: string;
  updatedAt: string;
}
