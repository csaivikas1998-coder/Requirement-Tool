import { Inject, Injectable } from '@nestjs/common';
import {
  BRANCH_STATES,
  rankBetween,
  type BranchDocumentInput,
  type BranchItemStatus,
  type BranchState,
  type BranchStatusView,
  type DocumentView,
  type Priority,
  type RichTextDoc,
  type SyncBranchInput,
} from '@rm/domain';
import { DATABASE, type Database } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { ArtifactsService } from '../artifacts/artifacts.service';
import { DocumentsService } from '../documents/documents.service';
import { LinksService } from '../links/links.service';
import { badRequest, notFound } from '../common/errors';
import type { ProjectContext } from '../access/access.service';
import { VariantsService } from './variants.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

/**
 * Branching for reuse: a branch is a new document whose items are copies of the
 * origin's items, each remembering the exact origin version it was copied from.
 * Later the branch can see what changed on either side and pull origin changes
 * into items it has not changed itself. Copies start in their type's initial
 * status, because an approval of the origin is not an approval of the copy.
 */
@Injectable()
export class BranchesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly artifacts: ArtifactsService,
    private readonly documents: DocumentsService,
    private readonly links: LinksService,
    private readonly variants: VariantsService,
  ) {}

  async branch(ctx: ActorCtx, documentId: string, input: BranchDocumentInput): Promise<DocumentView & { copied: number }> {
    const tree = await this.documents.tree(ctx, documentId);
    let rows = tree.rows;
    if (input.variantId) {
      const v = await this.variants.get(ctx, input.variantId);
      rows = VariantsService.filterRows(rows, new Set(v.features));
    }
    const newDocId = await this.db.transaction().execute(async (trx) => {
      const d = await trx
        .insertInto('documents')
        .values({
          project_id: ctx.projectId,
          title: input.title,
          description: `Branched from "${tree.document.title}"`,
          created_by: ctx.actorId,
          branched_from_document_id: documentId,
          branched_at: new Date(),
          branched_variant_id: input.variantId ?? null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const nodeMap = new Map<string, string>(); // origin node -> new node
      const keyMap = new Map<string, string>(); // origin key -> copy key
      const lastRank = new Map<string | null, string | null>();
      for (const r of rows) {
        const a = r.artifact;
        const copy = await this.artifacts.createInTx(trx, ctx, {
          itemType: a.itemType,
          title: a.title,
          content: a.content,
          priority: a.priority,
          attributes: a.attributes,
          applicability: a.applicability,
        });
        await trx.updateTable('artifacts').set({ branched_from_artifact_id: a.artifactId, branched_from_version_id: a.id }).where('id', '=', copy.id).execute();
        keyMap.set(a.key, copy.key);
        const parent = r.parentNodeId ? nodeMap.get(r.parentNodeId) ?? null : null;
        const rank = rankBetween(lastRank.get(parent) ?? null, null);
        lastRank.set(parent, rank);
        const n = await trx
          .insertInto('document_nodes')
          .values({ document_id: d.id, parent_node_id: parent, artifact_id: copy.id, rank, created_by: ctx.actorId })
          .returning('id')
          .executeTakeFirstOrThrow();
        nodeMap.set(r.nodeId, n.id);
      }
      // Links: copy each outgoing link of a copied item. A target that was copied
      // too points at its copy, otherwise at the same item as before.
      const originIds = rows.map((r) => r.artifact.artifactId);
      if (originIds.length) {
        const ls = await trx
          .selectFrom('links')
          .innerJoin('link_types', 'link_types.id', 'links.link_type_id')
          .innerJoin('artifacts as s', 's.id', 'links.source_id')
          .innerJoin('artifacts as t', 't.id', 'links.target_id')
          .select(['link_types.key as linkType', 's.key as sourceKey', 't.key as targetKey', 'link_types.retired'])
          .where('links.source_id', 'in', originIds)
          .where('links.deleted_at', 'is', null)
          .where('t.deleted_at', 'is', null)
          .execute();
        for (const l of ls) {
          if (l.retired) continue;
          await this.links.createInTx(trx, ctx, { linkType: l.linkType, sourceKey: keyMap.get(l.sourceKey)!, targetKey: keyMap.get(l.targetKey) ?? l.targetKey });
        }
      }
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'document.branched',
        entityType: 'document',
        entityId: d.id,
        after: { title: input.title, origin: documentId, originVersion: tree.document.versionNumber, variantId: input.variantId ?? null, copied: Object.fromEntries(keyMap) },
        reason: input.reason ?? null,
      });
      return d.id;
    });
    return { ...(await this.documents.get(ctx, newDocId)), copied: rows.length };
  }

  async status(ctx: ProjectContext, documentId: string): Promise<BranchStatusView> {
    const tree = await this.documents.tree(ctx, documentId);
    const doc = await this.db.selectFrom('documents').select(['branched_from_document_id', 'branched_at', 'branched_variant_id']).where('id', '=', documentId).executeTakeFirstOrThrow();
    const origin = doc.branched_from_document_id
      ? await this.db.selectFrom('documents').select(['id', 'title']).where('id', '=', doc.branched_from_document_id).executeTakeFirst()
      : undefined;
    const items: BranchItemStatus[] = [];
    const ids = tree.rows.map((r) => r.artifact.artifactId);
    const links = ids.length
      ? await this.db
          .selectFrom('artifacts as b')
          .innerJoin('artifact_versions as bv', 'bv.id', 'b.current_version_id')
          .innerJoin('artifact_versions as base', 'base.id', 'b.branched_from_version_id')
          .innerJoin('artifacts as o', 'o.id', 'b.branched_from_artifact_id')
          .innerJoin('artifact_versions as ov', 'ov.id', 'o.current_version_id')
          .select([
            'b.id as id',
            'b.key as key',
            'bv.title as title',
            'bv.content_hash as branchHash',
            'base.content_hash as baseHash',
            'base.version_number as baseVersion',
            'o.key as originKey',
            'o.deleted_at as originDeleted',
            'ov.title as originTitle',
            'ov.content_hash as originHash',
            'ov.version_number as originVersion',
          ])
          .where('b.id', 'in', ids)
          .execute()
      : [];
    const totals = Object.fromEntries(BRANCH_STATES.map((s) => [s, 0])) as Record<BranchState, number>;
    for (const l of links) {
      const branchChanged = l.branchHash !== l.baseHash;
      const originChanged = l.originHash !== l.baseHash;
      const state: BranchState = l.originDeleted ? 'origin_deleted' : branchChanged && originChanged ? 'both_changed' : branchChanged ? 'branch_changed' : originChanged ? 'origin_changed' : 'same';
      totals[state]++;
      items.push({ key: l.key, title: l.title, originKey: l.originKey, originTitle: l.originTitle, baseVersion: l.baseVersion, originVersion: l.originVersion, state });
    }
    return {
      document: { id: tree.document.id, title: tree.document.title },
      origin: origin ?? null,
      branchedAt: doc.branched_at?.toISOString() ?? null,
      variantId: doc.branched_variant_id,
      items,
      totals,
    };
  }

  /**
   * Pull origin changes into branch items that did not change themselves. An item
   * that changed on both sides is refused: someone has to merge it by hand.
   */
  async sync(ctx: ActorCtx, documentId: string, input: SyncBranchInput): Promise<{ updated: string[]; skipped: { key: string; state: BranchState }[] }> {
    const st = await this.status(ctx, documentId);
    if (!st.origin) throw badRequest('this document is not a branch');
    const byKey = new Map(st.items.map((i) => [i.key, i]));
    const updated: string[] = [];
    const skipped: { key: string; state: BranchState }[] = [];
    await this.db.transaction().execute(async (trx) => {
      for (const key of input.keys) {
        const item = byKey.get(key);
        if (!item) throw notFound(`${key} is not a branched item of this document`);
        if (item.state !== 'origin_changed') {
          skipped.push({ key, state: item.state });
          continue;
        }
        const b = await trx.selectFrom('artifacts').select(['id', 'version_number', 'branched_from_artifact_id', 'current_version_id']).where('project_id', '=', ctx.projectId).where('key', '=', key).where('deleted_at', 'is', null).executeTakeFirstOrThrow();
        const o = await trx
          .selectFrom('artifacts')
          .innerJoin('artifact_versions as v', 'v.id', 'artifacts.current_version_id')
          .select(['v.id as versionId', 'v.title', 'v.content', 'v.priority', 'v.custom_attributes', 'v.applicability'])
          .where('artifacts.id', '=', b.branched_from_artifact_id!)
          .executeTakeFirstOrThrow();
        const mine = await trx.selectFrom('artifact_versions').select('custom_attributes').where('id', '=', b.current_version_id).executeTakeFirstOrThrow();
        // Attributes the origin dropped are dropped here too (null clears one).
        const attributes: Record<string, unknown> = { ...o.custom_attributes };
        for (const k of Object.keys(mine.custom_attributes)) if (!(k in attributes)) attributes[k] = null;
        await this.artifacts.updateInTx(trx, ctx, key, b.version_number, {
          title: o.title,
          content: o.content as RichTextDoc,
          priority: o.priority as Priority | null,
          attributes,
          applicability: o.applicability,
          reason: input.reason ?? `Synced from ${item.originKey} v${item.originVersion}`,
        });
        await trx.updateTable('artifacts').set({ branched_from_version_id: o.versionId }).where('id', '=', b.id).execute();
        updated.push(key);
      }
      if (updated.length) {
        await this.audit.append(trx, {
          projectId: ctx.projectId,
          actorId: ctx.actorId,
          action: 'branch.synced',
          entityType: 'document',
          entityId: documentId,
          after: { updated, skipped },
          reason: input.reason ?? null,
        });
      }
    });
    return { updated, skipped };
  }
}
