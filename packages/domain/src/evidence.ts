import { z } from 'zod';

/**
 * Supporting evidence for traceability (design descriptions, ICDs, test reports,
 * procedures): these documents are typically large, so we store a link to where
 * they live, never the file itself. A project may optionally point at a
 * Google Drive / SharePoint folder so links can be picked from or checked
 * against it; this is a lightweight integration point, not a file browser.
 */
export const EVIDENCE_ENTITY_TYPES = ['artifact', 'baseline', 'baseline_set'] as const;
export const EvidenceEntityTypeSchema = z.enum(EVIDENCE_ENTITY_TYPES);
export type EvidenceEntityType = z.infer<typeof EvidenceEntityTypeSchema>;

export const UrlSchema = z.string().trim().max(2000).url('must be a valid URL (include https://)');

export const CreateEvidenceLinkSchema = z
  .object({
    entityType: EvidenceEntityTypeSchema,
    entityId: z.string().uuid(),
    url: UrlSchema,
    label: z.string().trim().max(300).optional(),
    /** Free text, e.g. "Design Description", "ICD", "Test Report", "Procedure". */
    docType: z.string().trim().max(100).optional(),
  })
  .strict();
export type CreateEvidenceLinkInput = z.infer<typeof CreateEvidenceLinkSchema>;

export interface EvidenceLinkView {
  id: string;
  entityType: EvidenceEntityType;
  entityId: string;
  url: string;
  label: string | null;
  docType: string | null;
  /** True when the project has a configured evidence folder and this URL is inside it. */
  inConfiguredFolder: boolean;
  createdAt: string;
  createdBy: { id: string; username: string };
}

export const EVIDENCE_PROVIDERS = ['google_drive', 'sharepoint'] as const;
export const EvidenceProviderSchema = z.enum(EVIDENCE_PROVIDERS);
export type EvidenceProvider = z.infer<typeof EvidenceProviderSchema>;

export const SetEvidenceConnectorSchema = z
  .object({
    provider: EvidenceProviderSchema,
    folderUrl: UrlSchema,
    displayName: z.string().trim().max(200).optional(),
  })
  .strict();
export type SetEvidenceConnectorInput = z.infer<typeof SetEvidenceConnectorSchema>;

export interface ProjectEvidenceConnectorView {
  provider: EvidenceProvider;
  folderUrl: string;
  displayName: string | null;
  updatedAt: string;
}

/** A URL counts as "in" a configured folder when it starts with the folder's URL. */
export function urlInFolder(url: string, folderUrl: string | null | undefined): boolean {
  if (!folderUrl) return false;
  return url.startsWith(folderUrl);
}
