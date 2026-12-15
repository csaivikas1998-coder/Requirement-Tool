import { Inject, Injectable } from '@nestjs/common';
import {
  canonicalJson,
  compareRank,
  rankBetween,
  richTextToPlain,
  roleAllows,
  validateAttributes,
  type ImportItemReport,
  type ImportReportView,
  type InterchangeFormat,
  type ItemTypeDefinition,
  type Priority,
  type RichTextDoc,
  type RichTextNode,
} from '@rm/domain';
import { DATABASE, json, liveFirst, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { ArtifactsService } from '../artifacts/artifacts.service';
import { ItemTypesService, type LoadedItemType } from '../item-types/item-types.service';
import { LinksService } from '../links/links.service';
import { AppError, forbidden, notFound } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

/** One item read from a file, already mapped to the project's vocabulary as far as possible. */
export interface ImportItem {
  /** Where it came from, for the report (ReqIF identifier, "row 12", "paragraph 30"). */
  source: string;
  /** Exchange identifier to remember (ReqIF IDENTIFIER). */
  externalId?: string;
  /** An ID of ours the file carries (ID column, [SYS-0001], ReqIF.ForeignID). */
  matchKey?: string;
  /** The file insists on matchKey (an ID column): a missing item is an error, not a new item. */
  matchKeyStrict?: boolean;
  itemType: string;
  title: string;
  content: RichTextDoc;
  /** Only compare plain text when deciding whether the body changed (formats that lose formatting). */
  plainTextOnly?: boolean;
  /** Keep the existing title of a matched item (the file has no title for it, e.g. Word text blocks). */
  keepTitle?: boolean;
  /** Keep the existing body of a matched item (the file has no body for it, e.g. Word headings). */
  keepContent?: boolean;
  status?: string;
  priority?: Priority | null;
  attributes: Record<string, unknown>;
  /** Unmapped values, kept in the extension bag. */
  extension: Record<string, unknown>;
  children: ImportItem[];
}

export interface ImportRelation {
  sourceRef: string;
  targetRef: string;
  /** The file's relation type name. */
  type: string;
  externalId?: string;
}

export interface ImportPlan {
  format: InterchangeFormat;
  title: string;
  /** SPECIFICATION identifier, or our own document id embedded in an exported file. */
  documentExternalId?: string;
  documentIdHint?: string;
  roots: ImportItem[];
  /** sourceRef/targetRef are ImportItem.source values (or ReqIF identifiers of existing items). */
  relations: ImportRelation[];
  warnings: string[];
  /** Files embedded in the archive (reqifz). */
  attachments?: { path: string; bytes: Buffer; mimeType: string | null }[];
}

export interface ImportOptions {
  documentId?: string;
  title?: string;
  dryRun: boolean;
  linkTypeMap: Record<string, string>;
  fileName?: string;
}

class Rollback extends Error {}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const RM_ARTIFACT_ID = new RegExp(`^_rm-(${UUID})$`, 'i');
export const RM_DOCUMENT_ID = new RegExp(`^_rm-doc-(${UUID})$`, 'i');
export const RM_LINK_ID = new RegExp(`^_rm-link-(${UUID})$`, 'i');

/**
 * Formatting-insensitive shape of a body for change detection: empty paragraphs
 * dropped, adjacent text runs with the same marks merged, marks sorted. A round
 * trip through Word or ReqIF must not look like an edit.
 */
export function normalizeDoc(doc: RichTextDoc): RichTextNode {
  const norm = (n: RichTextNode): RichTextNode | null => {
    if (n.type === 'text') {
      const marks = (n.marks ?? []).map((m) => ({ type: m.type, ...(m.attrs ? { attrs: m.attrs } : {}) })).sort((a, b) => a.type.localeCompare(b.type));
      return { type: 'text', text: n.text ?? '', ...(marks.length ? { marks } : {}) };
    }
    const kids: RichTextNode[] = [];
    for (const c of n.content ?? []) {
      const x = norm(c);
      if (!x) continue;
      const prev = kids[kids.length - 1];
      if (prev?.type === 'text' && x.type === 'text' && JSON.stringify(prev.marks ?? []) === JSON.stringify(x.marks ?? [])) prev.text = (prev.text ?? '') + (x.text ?? '');
      else kids.push(x);
    }
    if (n.type === 'paragraph' && !kids.some((k) => k.type !== 'text' || (k.text ?? '').trim())) return null;
    const attrs = n.attrs && Object.values(n.attrs).some((v) => v !== null && v !== undefined) ? n.attrs : undefined;
    return { type: n.type, ...(attrs ? { attrs } : {}), ...(kids.length ? { content: kids } : {}) };
  };
  return norm(doc as RichTextNode) ?? { type: 'doc' };
}

function flatten(items: ImportItem[], out: ImportItem[] = []): ImportItem[] {
  for (const i of items) {
    out.push(i);
    flatten(i.children, out);
  }
  return out;
}

/**
 * Applies an import plan (from ReqIF, Word or Excel) in one transaction:
 * match items by exchange identifier or ID, create or update them (each change is
 * a normal new version with suspect propagation and audit), place them in the
 * document tree in file order, create links, and keep anything unmappable in the
 * extension bag. Items the file does not mention are never deleted. Any error
 * rolls the whole import back; a dry run always rolls back.
 */
@Injectable()
export class ImportEngine {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly artifacts: ArtifactsService,
    private readonly itemTypes: ItemTypesService,
    private readonly links: LinksService,
  ) {}

  async apply(ctx: ActorCtx, plan: ImportPlan, opts: ImportOptions): Promise<ImportReportView> {
    if (!roleAllows(ctx.role, 'interchange.import')) throw forbidden(`role ${ctx.role} cannot import`);
    const report: ImportReportView = {
      format: plan.format,
      dryRun: opts.dryRun,
      document: null,
      items: [],
      links: { created: 0, existing: 0, skipped: [] },
      notInFile: [],
      warnings: [...plan.warnings],
      errors: [],
      totals: { created: 0, updated: 0, unchanged: 0, errors: 0 },
    };
    try {
      await this.db.transaction().execute(async (trx) => {
        await this.run(trx, ctx, plan, opts, report);
        if (report.errors.length || opts.dryRun) throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) {
        if (e instanceof AppError && e.status < 500) {
          report.errors.push(e.message);
        } else throw e;
      }
    }
    report.totals.errors = report.errors.length;
    return report;
  }

  private async run(trx: Tx, ctx: ActorCtx, plan: ImportPlan, opts: ImportOptions, report: ImportReportView): Promise<void> {
    const types = new Map<string, LoadedItemType>((await this.itemTypes.list(ctx.projectId, trx)).map((t) => [t.key, t]));
    const doc = await this.resolveDocument(trx, ctx, plan, opts, report);
    const all = flatten(plan.roots);
    const artifactOf = new Map<ImportItem, { id: string; key: string }>();
    const bySource = new Map<string, { id: string; key: string }>();
    const claimed = new Set<string>();

    for (const item of all) {
      const entry: ImportItemReport = { source: item.source, key: null, title: item.title, itemType: item.itemType, action: 'unchanged' };
      report.items.push(entry);
      const type = types.get(item.itemType);
      if (!type) {
        entry.action = 'error';
        entry.message = `unknown item type ${item.itemType}`;
        report.errors.push(`${item.source}: unknown item type ${item.itemType}`);
        continue;
      }
      try {
        const existing = await this.match(trx, ctx, item);
        if (existing && claimed.has(existing.id)) {
          throw new AppError(422, 'validation_failed', `${existing.key} appears more than once in the file`);
        }
        const { attributes, extension } = this.splitAttributes(type.definition, item.attributes);
        const ext = { ...item.extension, ...extension };
        let artifact: { id: string; key: string };
        if (!existing) {
          let status = item.status && type.definition.statuses.includes(item.status) ? item.status : undefined;
          if (status && type.definition.lockedStatuses.includes(status) && !roleAllows(ctx.role, 'artifact.edit_locked')) {
            report.warnings.push(`${item.source}: created as ${type.definition.initialStatus}, not ${status} (a locked status)`);
            ext.status = status;
            status = undefined;
          } else if (item.status && !status) {
            ext.status = item.status;
          }
          artifact = await this.artifacts.createInTx(trx, ctx, {
            itemType: type.key,
            title: item.title,
            content: item.content,
            status,
            priority: item.priority ?? undefined,
            attributes,
          });
          entry.action = 'created';
          report.totals.created++;
        } else {
          artifact = existing;
          const cur = await trx
            .selectFrom('artifacts as a')
            .innerJoin('artifact_versions as v', 'v.id', 'a.current_version_id')
            .select(['a.version_number', 'v.title', 'v.content', 'v.status', 'v.priority', 'v.custom_attributes'])
            .where('a.id', '=', existing.id)
            .executeTakeFirstOrThrow();
          if (cur && (await this.typeOf(trx, existing.id)) !== type.key) {
            report.warnings.push(`${existing.key}: the file says ${item.itemType}, the item is a ${await this.typeOf(trx, existing.id)}; the type is not changed`);
          }
          const patch: { title?: string; content?: RichTextDoc; priority?: Priority | null; attributes?: Record<string, unknown> } = {};
          const changed: string[] = [];
          if (!item.keepTitle && item.title !== cur.title) {
            patch.title = item.title;
            changed.push('title');
          }
          const contentDiffers = item.keepContent
            ? false
            : item.plainTextOnly
            ? richTextToPlain(item.content) !== richTextToPlain(cur.content as RichTextDoc)
            : canonicalJson(normalizeDoc(item.content)) !== canonicalJson(normalizeDoc(cur.content as RichTextDoc));
          if (contentDiffers) {
            patch.content = item.content;
            changed.push('text');
          }
          if (item.priority !== undefined && item.priority !== cur.priority) {
            patch.priority = item.priority;
            changed.push('priority');
          }
          const attrPatch: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(attributes)) {
            if (canonicalJson(v) !== canonicalJson(cur.custom_attributes[k] ?? null)) attrPatch[k] = v;
          }
          if (Object.keys(attrPatch).length) {
            patch.attributes = attrPatch;
            changed.push(...Object.keys(attrPatch).map((k) => `attr.${k}`));
          }
          if (item.status && item.status !== cur.status) {
            report.warnings.push(`${existing.key}: status is "${item.status}" in the file and "${cur.status}" here; imports do not change status (use the workflow)`);
          }
          if (changed.length) {
            await this.artifacts.updateInTx(trx, ctx, existing.key, cur.version_number, { ...patch, reason: `Imported from ${opts.fileName ?? plan.format.toUpperCase()}` });
            entry.action = 'updated';
            entry.changed = changed;
            report.totals.updated++;
          } else {
            report.totals.unchanged++;
          }
        }
        claimed.add(artifact.id);
        entry.key = artifact.key;
        artifactOf.set(item, artifact);
        bySource.set(item.source, artifact);
        if (item.externalId && !RM_ARTIFACT_ID.test(item.externalId)) {
          await trx
            .insertInto('reqif_identifiers')
            .values({ project_id: ctx.projectId, artifact_id: artifact.id, identifier: item.externalId })
            .onConflict((oc) => oc.doNothing())
            .execute();
        }
        if (Object.keys(ext).length) {
          entry.extension = Object.keys(ext);
          const prev = await trx.selectFrom('artifact_extensions').select('data').where('artifact_id', '=', artifact.id).executeTakeFirst();
          const data = { ...(prev?.data ?? {}), [plan.format === 'reqifz' ? 'reqif' : plan.format]: ext };
          await trx
            .insertInto('artifact_extensions')
            .values({ artifact_id: artifact.id, project_id: ctx.projectId, data: json(data) })
            .onConflict((oc) => oc.column('artifact_id').doUpdateSet({ data: json(data), updated_at: new Date() }))
            .execute();
        }
      } catch (e) {
        if (!(e instanceof AppError) || e.status >= 500) throw e;
        entry.action = 'error';
        entry.message = e.message;
        report.errors.push(`${item.source}${entry.key ? ` (${entry.key})` : ''}: ${e.message}`);
      }
    }
    if (report.errors.length) return;

    await this.place(trx, ctx, doc, plan.roots, artifactOf, report);
    await this.relate(trx, ctx, plan, opts, bySource, report);

    for (const a of plan.attachments ?? []) {
      const { createHash } = await import('node:crypto');
      await trx
        .insertInto('reqif_attachments')
        .values({ project_id: ctx.projectId, path: a.path, sha256: createHash('sha256').update(a.bytes).digest('hex'), mime_type: a.mimeType, bytes: a.bytes })
        .onConflict((oc) => oc.columns(['project_id', 'path']).doUpdateSet({ bytes: a.bytes, mime_type: a.mimeType }))
        .execute();
    }

    await this.audit.append(trx, {
      projectId: ctx.projectId,
      actorId: ctx.actorId,
      action: 'interchange.imported',
      entityType: 'document',
      entityId: doc.id,
      after: {
        format: plan.format,
        file: opts.fileName ?? null,
        created: report.totals.created,
        updated: report.totals.updated,
        unchanged: report.totals.unchanged,
        linksCreated: report.links.created,
      },
    });
  }

  private async typeOf(trx: Tx, artifactId: string): Promise<string> {
    const r = await trx.selectFrom('artifacts as a').innerJoin('item_types as t', 't.id', 'a.item_type_id').select('t.key').where('a.id', '=', artifactId).executeTakeFirstOrThrow();
    return r.key;
  }

  /** Values the schema accepts go to attributes; everything else to the extension bag. */
  private splitAttributes(def: ItemTypeDefinition, values: Record<string, unknown>): { attributes: Record<string, unknown>; extension: Record<string, unknown> } {
    const loose: ItemTypeDefinition = { ...def, attributes: def.attributes.map((a) => ({ ...a, required: false })) };
    const attributes: Record<string, unknown> = {};
    const extension: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      if (v === null || v === undefined || v === '') continue;
      const r = validateAttributes(loose, { [k]: v });
      if (r.ok && r.value[k] !== undefined) attributes[k] = r.value[k];
      else extension[`attr.${k}`] = v;
    }
    return { attributes, extension };
  }

  private async match(trx: Tx, ctx: ActorCtx, item: ImportItem): Promise<{ id: string; key: string } | null> {
    const live = (q: { id: string; key: string; deleted_at: Date | null } | undefined) => (q && !q.deleted_at ? { id: q.id, key: q.key } : null);
    if (item.externalId) {
      const m = RM_ARTIFACT_ID.exec(item.externalId);
      if (m) {
        const a = await trx.selectFrom('artifacts').select(['id', 'key', 'deleted_at']).where('id', '=', m[1]!.toLowerCase()).where('project_id', '=', ctx.projectId).executeTakeFirst();
        if (live(a)) return live(a);
      }
      const mapped = await trx
        .selectFrom('reqif_identifiers as r')
        .innerJoin('artifacts as a', 'a.id', 'r.artifact_id')
        .select(['a.id', 'a.key', 'a.deleted_at'])
        .where('r.project_id', '=', ctx.projectId)
        .where('r.identifier', '=', item.externalId)
        .executeTakeFirst();
      if (live(mapped)) return live(mapped);
    }
    if (item.matchKey) {
      const a = await trx.selectFrom('artifacts').select(['id', 'key', 'deleted_at']).where('project_id', '=', ctx.projectId).where('key', '=', item.matchKey).orderBy(liveFirst).executeTakeFirst();
      if (live(a)) return live(a);
      if (!item.matchKeyStrict) return null;
      if (a) throw new AppError(409, 'conflict', `${item.matchKey} was deleted; remove the ID from the file to import it as a new item`);
      throw new AppError(422, 'validation_failed', `no item ${item.matchKey} in this project (leave the ID empty to create a new item)`);
    }
    return null;
  }

  private async resolveDocument(trx: Tx, ctx: ActorCtx, plan: ImportPlan, opts: ImportOptions, report: ImportReportView): Promise<{ id: string; title: string }> {
    let docId: string | null = opts.documentId ?? null;
    if (!docId && plan.documentExternalId) {
      const m = RM_DOCUMENT_ID.exec(plan.documentExternalId);
      if (m) docId = m[1]!.toLowerCase();
      else {
        const mapped = await trx.selectFrom('reqif_document_identifiers').select('document_id').where('project_id', '=', ctx.projectId).where('identifier', '=', plan.documentExternalId).executeTakeFirst();
        docId = mapped?.document_id ?? null;
      }
    }
    if (!docId && plan.documentIdHint) docId = plan.documentIdHint;
    if (docId) {
      const d = await trx.selectFrom('documents').select(['id', 'title']).where('id', '=', docId).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
      if (d) {
        report.document = { id: d.id, title: d.title, created: false };
        return d;
      }
      if (opts.documentId) throw notFound(`document ${opts.documentId}`);
      report.warnings.push('the document this file came from no longer exists here; a new document is created');
    }
    if (!roleAllows(ctx.role, 'document.create')) throw forbidden(`role ${ctx.role} cannot create documents`);
    const title = opts.title ?? plan.title;
    const d = await trx.insertInto('documents').values({ project_id: ctx.projectId, title, description: null, created_by: ctx.actorId }).returning(['id', 'title']).executeTakeFirstOrThrow();
    await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'document.created', entityType: 'document', entityId: d.id, after: { title, importedFrom: plan.format } });
    if (plan.documentExternalId && !RM_DOCUMENT_ID.test(plan.documentExternalId)) {
      await trx.insertInto('reqif_document_identifiers').values({ project_id: ctx.projectId, document_id: d.id, identifier: plan.documentExternalId }).onConflict((oc) => oc.doNothing()).execute();
    }
    report.document = { id: d.id, title: d.title, created: true };
    return d;
  }

  /** Put every item where the file has it: same parent, same order among the imported siblings. */
  private async place(trx: Tx, ctx: ActorCtx, doc: { id: string }, roots: ImportItem[], artifactOf: Map<ImportItem, { id: string; key: string }>, report: ImportReportView): Promise<void> {
    const nodes = await trx.selectFrom('document_nodes').select(['id', 'parent_node_id', 'artifact_id', 'rank']).where('document_id', '=', doc.id).where('removed_at', 'is', null).execute();
    const byArtifact = new Map(nodes.map((n) => [n.artifact_id, n]));
    const placedArtifacts = new Set<string>();
    let changes = 0;
    const entryOf = (key: string) => report.items.find((i) => i.key === key);
    const visit = async (items: ImportItem[], parentNodeId: string | null): Promise<void> => {
      let prevRank: string | null = null;
      for (const item of items) {
        const a = artifactOf.get(item)!;
        if (placedArtifacts.has(a.id)) {
          report.warnings.push(`${a.key} appears twice in the file; it is placed once`);
          continue;
        }
        placedArtifacts.add(a.id);
        const siblings = nodes.filter((n) => n.parent_node_id === parentNodeId && n.artifact_id !== a.id).sort((x, y) => compareRank(x.rank, y.rank));
        const existing = byArtifact.get(a.id);
        const entry = entryOf(a.key);
        let node = existing;
        if (existing && existing.parent_node_id === parentNodeId && (prevRank === null || existing.rank > prevRank)) {
          if (entry) entry.placement = 'kept';
        } else {
          const next = siblings.find((s) => prevRank === null || s.rank > prevRank)?.rank ?? null;
          const rank = rankBetween(prevRank, next);
          if (existing) {
            await trx.updateTable('document_nodes').set({ parent_node_id: parentNodeId, rank }).where('id', '=', existing.id).execute();
            await this.audit.append(trx, {
              projectId: ctx.projectId,
              actorId: ctx.actorId,
              action: 'document.node_moved',
              entityType: 'document',
              entityId: doc.id,
              before: { nodeId: existing.id, parentNodeId: existing.parent_node_id, rank: existing.rank },
              after: { nodeId: existing.id, parentNodeId, rank, import: true },
            });
            existing.parent_node_id = parentNodeId;
            existing.rank = rank;
            if (entry) entry.placement = 'moved';
          } else {
            const row = await trx
              .insertInto('document_nodes')
              .values({ document_id: doc.id, parent_node_id: parentNodeId, artifact_id: a.id, rank, created_by: ctx.actorId })
              .returning(['id', 'parent_node_id', 'artifact_id', 'rank'])
              .executeTakeFirstOrThrow();
            nodes.push(row);
            byArtifact.set(a.id, row);
            node = row;
            await this.audit.append(trx, {
              projectId: ctx.projectId,
              actorId: ctx.actorId,
              action: 'document.node_added',
              entityType: 'document',
              entityId: doc.id,
              after: { nodeId: row.id, artifactKey: a.key, parentNodeId, rank, import: true },
            });
            if (entry) entry.placement = 'added';
          }
          changes++;
        }
        prevRank = node!.rank;
        await visit(item.children, node!.id);
      }
    };
    await visit(roots, null);
    if (changes) {
      await trx
        .updateTable('documents')
        .set((eb) => ({ version_number: eb('version_number', '+', 1), updated_at: new Date() }))
        .where('id', '=', doc.id)
        .execute();
    }
    const missing = nodes.filter((n) => !placedArtifacts.has(n.artifact_id));
    if (missing.length) {
      const refs = await this.links.refs(missing.map((n) => n.artifact_id), trx);
      report.notInFile = missing.map((n) => ({ key: refs.get(n.artifact_id)!.key, title: refs.get(n.artifact_id)!.title })).sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    }
  }

  private async relate(trx: Tx, ctx: ActorCtx, plan: ImportPlan, opts: ImportOptions, bySource: Map<string, { id: string; key: string }>, report: ImportReportView): Promise<void> {
    if (!plan.relations.length) return;
    const linkTypes = await trx.selectFrom('link_types').select(['id', 'key', 'name', 'reverse_name', 'retired']).where('project_id', '=', ctx.projectId).execute();
    const findType = (name: string) => {
      const mapped = opts.linkTypeMap[name];
      const n = (mapped ?? name).toLowerCase().replace(/[\s-]+/g, '_');
      return linkTypes.find((t) => !t.retired && (t.key === n || t.name.toLowerCase().replace(/[\s-]+/g, '_') === n));
    };
    const resolve = async (ref: string): Promise<{ id: string; key: string } | null> => {
      const hit = bySource.get(ref);
      if (hit) return hit;
      return this.match(trx, ctx, { externalId: ref } as ImportItem).catch(() => null);
    };
    for (const r of plan.relations) {
      const lt = findType(r.type);
      const s = await resolve(r.sourceRef);
      const t = await resolve(r.targetRef);
      const skip = (reason: string) => report.links.skipped.push({ source: s?.key ?? r.sourceRef, target: t?.key ?? r.targetRef, type: r.type, reason });
      if (!lt) {
        skip(`no link type "${r.type}" in this project (map it with linkTypeMap)`);
        continue;
      }
      if (!s || !t) {
        skip('an end of the relation is not in the file or this project');
        continue;
      }
      if (s.id === t.id) {
        skip('a link cannot point at its own source');
        continue;
      }
      const dup = await trx.selectFrom('links').select('id').where('source_id', '=', s.id).where('target_id', '=', t.id).where('link_type_id', '=', lt.id).where('deleted_at', 'is', null).executeTakeFirst();
      let linkId = dup?.id;
      if (dup) report.links.existing++;
      else {
        linkId = await this.links.createInTx(trx, ctx, { sourceKey: s.key, targetKey: t.key, linkType: lt.key, reason: `Imported from ${opts.fileName ?? plan.format.toUpperCase()}` });
        report.links.created++;
      }
      if (r.externalId && !RM_LINK_ID.test(r.externalId)) {
        await trx.insertInto('reqif_link_identifiers').values({ project_id: ctx.projectId, link_id: linkId!, identifier: r.externalId }).onConflict((oc) => oc.doNothing()).execute();
      }
    }
  }
}
