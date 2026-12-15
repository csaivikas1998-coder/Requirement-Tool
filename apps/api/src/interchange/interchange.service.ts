import { Inject, Injectable } from '@nestjs/common';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { roleAllows, type ImportQuery, type ImportReportView, type InterchangeFormat, type ItemTypeDefinition } from '@rm/domain';
import { DATABASE, type Database } from '../db/database';
import { DocumentsService } from '../documents/documents.service';
import { ItemTypesService } from '../item-types/item-types.service';
import { VariantsService } from '../variants/variants.service';
import { badRequest, forbidden, unprocessable } from '../common/errors';
import type { ProjectContext } from '../access/access.service';
import { ImportEngine, RM_ARTIFACT_ID, type ImportPlan } from './import-engine';
import { exportReqif, parseReqif, type ExportInput, type ExportItem } from './reqif';
import { exportXlsx, parseXlsx } from './xlsx';
import { exportDocx, parseDocx } from './docx';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

export interface ExportedFile {
  fileName: string;
  contentType: string;
  body: Buffer;
}

const MIME: Record<InterchangeFormat, string> = {
  reqif: 'application/xml',
  reqifz: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9 ._-]+/g, '').trim().replace(/\s+/g, '_').slice(0, 80) || 'document';

/** Guess a file's format from its first bytes (zip vs XML) and, for zips, what is inside. */
export function sniffFormat(buf: Buffer, fileName?: string): InterchangeFormat {
  const ext = fileName?.toLowerCase().split('.').pop();
  if (ext && (['reqif', 'reqifz', 'docx', 'xlsx'] as string[]).includes(ext)) return ext as InterchangeFormat;
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const names = Object.keys(unzipSync(new Uint8Array(buf), { filter: (f) => f.name.endsWith('.reqif') || f.name === 'word/document.xml' || f.name === 'xl/workbook.xml' }));
    if (names.some((n) => n.endsWith('.reqif'))) return 'reqifz';
    if (names.includes('word/document.xml')) return 'docx';
    if (names.includes('xl/workbook.xml')) return 'xlsx';
    throw badRequest('unrecognised zip file: expected .reqifz, .docx or .xlsx');
  }
  const head = buf.subarray(0, 4000).toString('utf8');
  if (/<REQ-IF[\s>]/.test(head) || /<(\w+:)?REQ-IF[\s>]/.test(head)) return 'reqif';
  throw badRequest('unrecognised file: expected ReqIF (.reqif/.reqifz), Word (.docx) or Excel (.xlsx)');
}

/**
 * ReqIF, Word and Excel round trips. Every export of a document carries enough
 * identity (ReqIF IDENTIFIERs, the ID column, [SYS-0001] markers / bookmarks) that
 * re-importing the edited file updates the same items instead of duplicating them.
 */
@Injectable()
export class InterchangeService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly documents: DocumentsService,
    private readonly itemTypes: ItemTypesService,
    private readonly variants: VariantsService,
    private readonly engine: ImportEngine,
  ) {}

  /** The document as it will be exported: rows in tree order (filtered to a variant), with identity and extensions. */
  async exportInput(ctx: ProjectContext, documentId: string, variantId?: string): Promise<ExportInput> {
    const tree = variantId ? await this.variants.filteredTree(ctx, documentId, variantId) : await this.documents.tree(ctx, documentId);
    const variant = variantId ? await this.variants.get(ctx, variantId) : null;
    const ids = tree.rows.map((r) => r.artifact.artifactId);
    const mapped = ids.length ? await this.db.selectFrom('reqif_identifiers').select(['artifact_id', 'identifier']).where('project_id', '=', ctx.projectId).where('artifact_id', 'in', ids).execute() : [];
    const identOf = new Map(mapped.map((m) => [m.artifact_id, m.identifier]));
    const ext = ids.length ? await this.db.selectFrom('artifact_extensions').select(['artifact_id', 'data']).where('artifact_id', 'in', ids).execute() : [];
    const extOf = new Map(ext.map((e) => [e.artifact_id, e.data]));
    const docIdent = await this.db.selectFrom('reqif_document_identifiers').select('identifier').where('document_id', '=', documentId).executeTakeFirst();
    const items: ExportItem[] = tree.rows.map((r) => ({
      artifactId: r.artifact.artifactId,
      nodeId: r.nodeId,
      parentNodeId: r.parentNodeId,
      key: r.artifact.key,
      itemType: r.artifact.itemType,
      title: r.artifact.title,
      content: r.artifact.content,
      status: r.artifact.status,
      priority: r.artifact.priority,
      attributes: r.artifact.attributes,
      lastChange: r.artifact.createdAt,
      identifier: identOf.get(r.artifact.artifactId) ?? `_rm-${r.artifact.artifactId}`,
      extension: extOf.get(r.artifact.artifactId) ?? {},
    }));
    const links = ids.length
      ? await this.db
          .selectFrom('links as l')
          .innerJoin('link_types as t', 't.id', 'l.link_type_id')
          .leftJoin('reqif_link_identifiers as ri', 'ri.link_id', 'l.id')
          .select(['l.id', 'l.source_id', 'l.target_id', 'l.updated_at', 't.key', 't.name', 'ri.identifier'])
          .where('l.deleted_at', 'is', null)
          .where('l.source_id', 'in', ids)
          .where('l.target_id', 'in', ids)
          .execute()
      : [];
    const types = await this.itemTypes.list(ctx.projectId);
    return {
      projectKey: ctx.projectKey,
      document: { id: tree.document.id, title: tree.document.title, identifier: docIdent?.identifier ?? `_rm-doc-${tree.document.id}`, updatedAt: tree.document.updatedAt },
      itemTypes: types.map((t) => ({ key: t.key, definition: t.definition })),
      items,
      links: links.map((l) => ({ identifier: l.identifier ?? `_rm-link-${l.id}`, linkType: l.key, linkTypeName: l.name, sourceId: l.source_id, targetId: l.target_id, lastChange: l.updated_at.toISOString() })),
      variant: variant ? { name: variant.name, features: variant.features } : null,
    };
  }

  async export(ctx: ProjectContext, documentId: string, format: InterchangeFormat, opts: { variantId?: string; template?: Buffer } = {}): Promise<ExportedFile> {
    const input = await this.exportInput(ctx, documentId, opts.variantId);
    const base = fileSafe(`${input.document.title}${input.variant ? `-${input.variant.name}` : ''}`);
    let body: Buffer;
    switch (format) {
      case 'reqif':
        body = Buffer.from(exportReqif(input), 'utf8');
        break;
      case 'reqifz': {
        const files: Record<string, Uint8Array> = { [`${base}.reqif`]: strToU8(exportReqif(input)) };
        const atts = await this.attachmentsFor(ctx, input);
        for (const a of atts) files[a.path] = new Uint8Array(a.bytes);
        // Fixed timestamps keep the archive byte-identical between exports.
        body = Buffer.from(zipSync(files, { mtime: new Date('2000-01-01T00:00:00Z'), level: 6 }));
        break;
      }
      case 'xlsx':
        body = await exportXlsx(input);
        break;
      case 'docx':
        try {
          body = exportDocx(input, opts.template);
        } catch (e) {
          if (opts.template && e instanceof Error) throw badRequest(e.message);
          throw e;
        }
        break;
    }
    return { fileName: `${base}.${format}`, contentType: MIME[format], body };
  }

  /** Attachments (images, OLE objects) referenced by <object data="..."> in the exported items. */
  private async attachmentsFor(ctx: ProjectContext, input: ExportInput): Promise<{ path: string; bytes: Buffer }[]> {
    const paths = new Set<string>();
    const walk = (n: { type: string; attrs?: Record<string, unknown>; content?: unknown[] }) => {
      if (n.type === 'embeddedObject' && typeof n.attrs?.data === 'string') paths.add(n.attrs.data);
      for (const c of (n.content ?? []) as (typeof n)[]) walk(c);
    };
    for (const i of input.items) walk(i.content);
    if (!paths.size) return [];
    return this.db.selectFrom('reqif_attachments').select(['path', 'bytes']).where('project_id', '=', ctx.projectId).where('path', 'in', [...paths]).execute();
  }

  async import(ctx: ActorCtx, file: Buffer, q: ImportQuery, fileName?: string): Promise<ImportReportView> {
    if (!roleAllows(ctx.role, 'interchange.import')) throw forbidden(`role ${ctx.role} cannot import`);
    const format = q.format ?? sniffFormat(file, fileName);
    const parseMap = (s: string | undefined, what: string): Record<string, string> => {
      if (!s) return {};
      try {
        const v = JSON.parse(s) as unknown;
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error();
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)]));
      } catch {
        throw badRequest(`${what} must be a JSON object such as {"Requirement":"SystemReq"}`);
      }
    };
    const typeMap = parseMap(q.typeMap, 'typeMap');
    const linkTypeMap = parseMap(q.linkTypeMap, 'linkTypeMap');
    const types = await this.itemTypes.list(ctx.projectId);
    const typeList = types.map((t) => ({ key: t.key, prefix: t.prefix, definition: t.definition as ItemTypeDefinition }));
    const defaultItemType = q.defaultItemType ?? 'SystemReq';
    if (!types.some((t) => t.key === defaultItemType)) throw unprocessable(`default item type ${defaultItemType} is not in this project`);
    for (const v of Object.values(typeMap)) if (!types.some((t) => t.key === v)) throw unprocessable(`typeMap names unknown item type ${v}`);

    let plan: ImportPlan;
    try {
      switch (format) {
        case 'reqif':
          plan = parseReqif(file.toString('utf8'), { itemTypes: typeList, typeMap, defaultItemType });
          break;
        case 'reqifz': {
          const files = unzipSync(new Uint8Array(file));
          const main = Object.keys(files).filter((n) => n.toLowerCase().endsWith('.reqif')).sort()[0];
          if (!main) throw new Error('the archive holds no .reqif file');
          plan = parseReqif(strFromU8(files[main]!), { itemTypes: typeList, typeMap, defaultItemType });
          plan.format = 'reqifz';
          plan.attachments = Object.entries(files)
            .filter(([n]) => n !== main && !n.endsWith('/') && !n.toLowerCase().endsWith('.reqif'))
            .map(([path, bytes]) => ({ path, bytes: Buffer.from(bytes), mimeType: null }));
          break;
        }
        case 'xlsx':
          plan = await parseXlsx(file, { itemTypes: typeList, typeMap, defaultItemType });
          break;
        case 'docx':
          plan = parseDocx(file, {
            itemTypes: typeList,
            defaultItemType,
            requirementStyles: q.requirementStyles ? q.requirementStyles.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
            requirementRegex: q.requirementRegex,
          });
          break;
      }
    } catch (e) {
      if (e instanceof Error && !('status' in e)) throw badRequest(`could not read the ${format} file: ${e.message}`);
      throw e;
    }
    return this.engine.apply(ctx, plan, { documentId: q.documentId, title: q.title, dryRun: q.dryRun, linkTypeMap, fileName });
  }

  static isRmIdentifier(s: string): boolean {
    return RM_ARTIFACT_ID.test(s);
  }
}
