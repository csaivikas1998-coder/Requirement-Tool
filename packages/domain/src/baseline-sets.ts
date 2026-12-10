import { z } from 'zod';

/**
 * Section 3.6: a Baseline Set / Global Configuration groups one baseline per
 * document (e.g. System Spec v2.0 + Software Spec v1.4 + Test Plan v1.2) so
 * cross-document traceability can be checked against a single frozen configuration.
 * Membership is fixed at creation; name/description may still be edited.
 */
export const CreateBaselineSetSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000).optional(),
    baselineIds: z.array(z.string().uuid()).min(1).max(200).refine((v) => new Set(v).size === v.length, 'duplicate baselines'),
  })
  .strict();
export type CreateBaselineSetInput = z.infer<typeof CreateBaselineSetSchema>;

export const UpdateBaselineSetSchema = z
  .object({ name: z.string().trim().min(1).max(200).optional(), description: z.string().max(5000).nullable().optional() })
  .strict();
export type UpdateBaselineSetInput = z.infer<typeof UpdateBaselineSetSchema>;

export interface BaselineSetMemberView {
  baselineId: string;
  baselineName: string;
  documentId: string;
  documentTitle: string;
  nodeCount: number;
  linkCount: number;
  snapshotHash: string;
  createdAt: string;
}

export interface BaselineSetView {
  id: string;
  name: string;
  description: string | null;
  versionNumber: number;
  members: BaselineSetMemberView[];
  createdAt: string;
  createdBy: { id: string; username: string };
}
