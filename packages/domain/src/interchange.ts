import { z } from 'zod';

/** Phase 4 interchange: ReqIF 1.2, Word (.docx) and Excel (.xlsx) round trips. */

export const INTERCHANGE_FORMATS = ['reqif', 'reqifz', 'docx', 'xlsx'] as const;
export type InterchangeFormat = (typeof INTERCHANGE_FORMATS)[number];

const bool = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

/** Query string of an import request. The file itself is the request body. */
export const ImportQuerySchema = z
  .object({
    format: z.enum(INTERCHANGE_FORMATS).optional(),
    /** Import into (merge with) this document. Default: match by the file's own identifiers, or create one. */
    documentId: z.string().uuid().optional(),
    /** Title for a newly created document. */
    title: z.string().trim().min(1).max(300).optional(),
    /** Report what would happen, change nothing. */
    dryRun: bool,
    /** Item type for content the file does not type (Word paragraphs, unmapped ReqIF types). */
    defaultItemType: z.string().max(40).optional(),
    /** JSON object: file type name -> project item type key (ReqIF SPEC-OBJECT-TYPE, Excel Type column). */
    typeMap: z.string().max(5000).optional(),
    /** JSON object: file relation type name -> project link type key. */
    linkTypeMap: z.string().max(5000).optional(),
    /** Word: paragraph style names that mark a new requirement. Comma separated. */
    requirementStyles: z.string().max(1000).optional(),
    /** Word: regular expression whose 1st group is an existing ID and 2nd group the title. */
    requirementRegex: z.string().max(500).optional(),
    /** Phase 4 variants: only import into / export the given variant (export only). */
    variantId: z.string().uuid().optional(),
  })
  .strict();
export type ImportQuery = z.infer<typeof ImportQuerySchema>;

export interface ImportItemReport {
  /** Where the item came from in the file (ReqIF identifier, row number, paragraph). */
  source: string;
  key: string | null;
  title: string;
  itemType: string;
  action: 'created' | 'updated' | 'unchanged' | 'error';
  /** Fields that changed (updates). */
  changed?: string[];
  /** Placed into or moved within the document. */
  placement?: 'added' | 'moved' | 'kept';
  /** Values kept in the extension bag because the project schema has no place for them. */
  extension?: string[];
  message?: string;
}

export interface ImportReportView {
  format: InterchangeFormat;
  dryRun: boolean;
  document: { id: string; title: string; created: boolean } | null;
  items: ImportItemReport[];
  links: { created: number; existing: number; skipped: { source: string; target: string; type: string; reason: string }[] };
  /** Items in the document that the file does not mention. They are kept, never deleted. */
  notInFile: { key: string; title: string }[];
  warnings: string[];
  errors: string[];
  totals: { created: number; updated: number; unchanged: number; errors: number };
}
