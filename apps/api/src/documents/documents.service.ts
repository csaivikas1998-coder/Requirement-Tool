import { Inject, Injectable } from '@nestjs/common';
import {
  compareRank,
  rankBetween,
  roleAllows,
  type AddNodeInput,
  type DocumentRowView,
  type DocumentTreeView,
  type DocumentView,
  type Placement,
} from '@rm/domain';
import { DATABASE, type Database, type Tx, liveFirst } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { ArtifactsService } from '../artifacts/artifacts.service';
import { LinksService } from '../links/links.service';
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

interface NodeRow {
  id: string;
  parent_node_id: string | null;
  artifact_id: string;
  rank: string;
}

interface DocRow {
  id: string;
  project_id: string;
  title: string;
  description: string | null;
  version_number: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly artifacts: ArtifactsService,
    private readonly links: LinksService,
  ) {}

  private view(ctx: ProjectContext, d: DocRow): DocumentView {
    return {
      id: d.id,
      projectKey: ctx.projectKey,
      title: d.title,
      description: d.description,
      versionNumber: d.version_number,
      createdAt: d.created_at.toISOString(),
      updatedAt: d.updated_at.toISOString(),
    };
  }

  private async loadDoc(ctx: ProjectContext, id: string, trx?: Tx, lock = false): Promise<DocRow> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound(`document ${id}`);
    let q = (trx ?? this.db).selectFrom('documents').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null);
    if (lock) q = q.forUpdate();
    const d = await q.executeTakeFirst();
    if (!d) throw notFound(`document ${id}`);
    return d;
  }

  /** Lock the document row and check the client's ETag: every structural change bumps the version. */
  private async lockForEdit(trx: Tx, ctx: ProjectContext, id: string, expected: number): Promise<DocRow> {
    const d = await this.loadDoc(ctx, id, trx, true);
    if (d.version_number !== expected) {
      throw preconditionFailed(`document changed since you loaded it (now version ${d.version_number})`, { currentVersion: d.version_number });
    }
    return d;
  }

  private async bump(trx: Tx, d: DocRow): Promise<number> {
    const next = d.version_number + 1;
    await trx.updateTable('documents').set({ version_number: next, updated_at: new Date() }).where('id', '=', d.id).execute();
    return next;
  }

  private async liveNodes(trx: Tx | Database, documentId: string): Promise<NodeRow[]> {
    return trx
      .selectFrom('document_nodes')
      .select(['id', 'parent_node_id', 'artifact_id', 'rank'])
      .where('document_id', '=', documentId)
      .where('removed_at', 'is', null)
      .execute();
  }

  // ------------------------------------------------------------------ documents

  async list(ctx: ProjectContext): Promise<DocumentView[]> {
    const rows = await this.db.selectFrom('documents').selectAll().where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).orderBy('title').execute();
    return rows.map((d) => this.view(ctx, d));
  }

  async get(ctx: ProjectContext, id: string): Promise<DocumentView> {
    return this.view(ctx, await this.loadDoc(ctx, id));
  }

  async create(ctx: ActorCtx, input: { title: string; description?: string }): Promise<DocumentView> {
    const d = await this.db.transaction().execute(async (trx) => {
      const d = await trx
        .insertInto('documents')
        .values({ project_id: ctx.projectId, title: input.title, description: input.description ?? null, created_by: ctx.actorId })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'document.created',
        entityType: 'document',
        entityId: d.id,
        after: { title: d.title, description: d.description },
      });
      return d;
    });
    return this.view(ctx, d);
  }

  async update(ctx: ActorCtx, id: string, expected: number, input: { title?: string; description?: string | null }): Promise<DocumentView> {
    const d = await this.db.transaction().execute(async (trx) => {
      const d = await this.lockForEdit(trx, ctx, id, expected);
      const next = { title: input.title ?? d.title, description: input.description === undefined ? d.description : input.description };
      await trx.updateTable('documents').set(next).where('id', '=', id).execute();
      await this.bump(trx, d);
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'document.updated',
        entityType: 'document',
        entityId: id,
        before: { title: d.title, description: d.description },
        after: next,
      });
      return this.loadDoc(ctx, id, trx);
    });
    return this.view(ctx, d);
  }

  /** Soft delete. Nodes are kept for history; artifacts are untouched. */
  async softDelete(ctx: ActorCtx, id: string, expected: number, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const d = await this.lockForEdit(trx, ctx, id, expected);
      const now = new Date();
      await trx.updateTable('documents').set({ deleted_at: now, deleted_by: ctx.actorId, version_number: d.version_number + 1 }).where('id', '=', id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'document.deleted',
        entityType: 'document',
        entityId: id,
        before: { title: d.title },
        after: { deletedAt: now.toISOString() },
        reason,
      });
    });
  }

  // ------------------------------------------------------------------ tree

  /** Depth-first, rank-ordered rows with computed outline numbers (1, 1.1, 1.2, 2 ...). */
  async tree(ctx: ProjectContext, id: string): Promise<DocumentTreeView> {
    const d = await this.loadDoc(ctx, id);
    const nodes = await this.liveNodes(this.db, id);
    const artifacts = await this.artifacts.viewsByIds(ctx, [...new Set(nodes.map((n) => n.artifact_id))]);
    const usage = new Map<string, number>();
    if (nodes.length) {
      const counts = await this.db
        .selectFrom('document_nodes as n')
        .innerJoin('documents as d', 'd.id', 'n.document_id')
        .select(['n.artifact_id'])
        .select((eb) => eb.fn.countAll<string>().as('c'))
        .where('n.artifact_id', 'in', nodes.map((n) => n.artifact_id))
        .where('n.removed_at', 'is', null)
        .where('d.deleted_at', 'is', null)
        .groupBy('n.artifact_id')
        .execute();
      for (const c of counts) usage.set(c.artifact_id, Number(c.c));
    }
    const linkCounts = await this.links.countsFor([...new Set(nodes.map((n) => n.artifact_id))]);
    const children = new Map<string | null, NodeRow[]>();
    for (const n of nodes) {
      const list = children.get(n.parent_node_id) ?? [];
      list.push(n);
      children.set(n.parent_node_id, list);
    }
    for (const list of children.values()) list.sort((a, b) => compareRank(a.rank, b.rank));
    const rows: DocumentRowView[] = [];
    const walk = (parent: string | null, prefix: string, depth: number): void => {
      (children.get(parent) ?? []).forEach((n, i) => {
        const outline = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
        rows.push({
          nodeId: n.id,
          parentNodeId: n.parent_node_id,
          rank: n.rank,
          depth,
          outline,
          artifact: artifacts.get(n.artifact_id)!,
          usageCount: usage.get(n.artifact_id) ?? 1,
          links: linkCounts.get(n.artifact_id) ?? { outgoing: 0, incoming: 0, suspect: 0 },
        });
        walk(n.id, outline, depth + 1);
      });
    };
    walk(null, '', 0);
    return { document: this.view(ctx, d), rows };
  }

  /** Turn a placement (parent + after-sibling) into a rank, validating both against the live tree. */
  private placementRank(nodes: NodeRow[], placement: Placement, movingId?: string): string {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    if (placement.parentNodeId && !byId.has(placement.parentNodeId)) throw badRequest('parent node is not in this document');
    if (movingId && placement.parentNodeId) {
      // A node cannot move under itself or its own descendants.
      for (let cur: string | null = placement.parentNodeId; cur; cur = byId.get(cur)?.parent_node_id ?? null) {
        if (cur === movingId) throw badRequest('a node cannot be moved under itself or its descendants');
      }
    }
    const siblings = nodes
      .filter((n) => n.parent_node_id === placement.parentNodeId && n.id !== movingId)
      .sort((a, b) => compareRank(a.rank, b.rank));
    let before: string | null = null;
    let after: string | null = siblings[0]?.rank ?? null;
    if (placement.afterNodeId) {
      if (placement.afterNodeId === movingId) throw badRequest('a node cannot be placed after itself');
      const idx = siblings.findIndex((s) => s.id === placement.afterNodeId);
      if (idx < 0) throw badRequest('afterNodeId must be a sibling under the given parent');
      before = siblings[idx]!.rank;
      after = siblings[idx + 1]?.rank ?? null;
    }
    return rankBetween(before, after);
  }

  /** Add a new artifact, or reuse an existing one, at a position in the tree. */
  async addNode(ctx: ActorCtx, id: string, expected: number, input: AddNodeInput): Promise<{ nodeId: string; artifactKey: string; documentVersion: number }> {
    if (input.create && !roleAllows(ctx.role, 'artifact.create')) throw forbidden(`role ${ctx.role} cannot artifact.create`);
    return this.db.transaction().execute(async (trx) => {
      const d = await this.lockForEdit(trx, ctx, id, expected);
      const nodes = await this.liveNodes(trx, id);
      const rank = this.placementRank(nodes, input.placement);
      let artifact: { id: string; key: string };
      if (input.create) {
        artifact = await this.artifacts.createInTx(trx, ctx, input.create);
      } else {
        const a = await trx
          .selectFrom('artifacts')
          .select(['id', 'key', 'deleted_at'])
          .where('project_id', '=', ctx.projectId)
          .where('key', '=', input.artifactKey!)
          .orderBy(liveFirst)
          .orderBy('deleted_at', 'desc')
          .executeTakeFirst();
        if (!a) throw notFound(`artifact ${input.artifactKey}`);
        if (a.deleted_at) throw conflict(`artifact ${a.key} is deleted`);
        if (nodes.some((n) => n.artifact_id === a.id)) throw conflict(`${a.key} is already in this document`);
        artifact = a;
      }
      const node = await trx
        .insertInto('document_nodes')
        .values({ document_id: id, parent_node_id: input.placement.parentNodeId, artifact_id: artifact.id, rank, created_by: ctx.actorId })
        .returning(['id'])
        .executeTakeFirstOrThrow();
      const documentVersion = await this.bump(trx, d);
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'document.node_added',
        entityType: 'document',
        entityId: id,
        after: { nodeId: node.id, artifactKey: artifact.key, parentNodeId: input.placement.parentNodeId, rank, reused: !input.create, documentVersion },
      });
      return { nodeId: node.id, artifactKey: artifact.key, documentVersion };
    });
  }

  /** Reorder / re-parent. The artifact and its key are untouched. */
  async moveNode(ctx: ActorCtx, id: string, nodeId: string, expected: number, placement: Placement): Promise<{ documentVersion: number }> {
    return this.db.transaction().execute(async (trx) => {
      const d = await this.lockForEdit(trx, ctx, id, expected);
      const nodes = await this.liveNodes(trx, id);
      const node = nodes.find((n) => n.id === nodeId);
      if (!node) throw notFound(`node ${nodeId}`);
      const rank = this.placementRank(nodes, placement, nodeId);
      await trx.updateTable('document_nodes').set({ parent_node_id: placement.parentNodeId, rank }).where('id', '=', nodeId).execute();
      const documentVersion = await this.bump(trx, d);
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'document.node_moved',
        entityType: 'document',
        entityId: id,
        before: { nodeId, parentNodeId: node.parent_node_id, rank: node.rank },
        after: { nodeId, parentNodeId: placement.parentNodeId, rank, documentVersion },
      });
      return { documentVersion };
    });
  }

  /**
   * Remove a node and its subtree from the document (soft). With deleteArtifacts,
   * artifacts that are no longer used in any document are soft-deleted too.
   */
  async removeNode(ctx: ActorCtx, id: string, nodeId: string, expected: number, reason: string, deleteArtifacts: boolean): Promise<{ documentVersion: number; removed: string[]; deletedArtifacts: string[] }> {
    if (deleteArtifacts && !roleAllows(ctx.role, 'artifact.delete')) throw forbidden(`role ${ctx.role} cannot artifact.delete`);
    return this.db.transaction().execute(async (trx) => {
      const d = await this.lockForEdit(trx, ctx, id, expected);
      const nodes = await this.liveNodes(trx, id);
      if (!nodes.some((n) => n.id === nodeId)) throw notFound(`node ${nodeId}`);
      const subtree = new Set([nodeId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const n of nodes) {
          if (n.parent_node_id && subtree.has(n.parent_node_id) && !subtree.has(n.id)) {
            subtree.add(n.id);
            grew = true;
          }
        }
      }
      const now = new Date();
      await trx.updateTable('document_nodes').set({ removed_at: now, removed_by: ctx.actorId }).where('id', 'in', [...subtree]).execute();
      const artifactIds = nodes.filter((n) => subtree.has(n.id)).map((n) => n.artifact_id);
      const keys = await trx.selectFrom('artifacts').select(['id', 'key']).where('id', 'in', artifactIds).execute();
      const documentVersion = await this.bump(trx, d);
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'document.node_removed',
        entityType: 'document',
        entityId: id,
        before: { nodes: nodes.filter((n) => subtree.has(n.id)).map((n) => ({ nodeId: n.id, parentNodeId: n.parent_node_id, rank: n.rank, artifactKey: keys.find((k) => k.id === n.artifact_id)?.key })) },
        after: { documentVersion },
        reason,
      });
      const deletedArtifacts: string[] = [];
      if (deleteArtifacts) {
        for (const k of keys) {
          const stillUsed = await trx
            .selectFrom('document_nodes as n')
            .innerJoin('documents as dd', 'dd.id', 'n.document_id')
            .select('n.id')
            .where('n.artifact_id', '=', k.id)
            .where('n.removed_at', 'is', null)
            .where('dd.deleted_at', 'is', null)
            .executeTakeFirst();
          const isDeleted = await trx.selectFrom('artifacts').select('deleted_at').where('id', '=', k.id).executeTakeFirstOrThrow();
          if (!stillUsed && !isDeleted.deleted_at) {
            await this.artifacts.softDeleteInTx(trx, ctx, k.key, reason);
            deletedArtifacts.push(k.key);
          }
        }
      }
      return { documentVersion, removed: [...subtree], deletedArtifacts };
    });
  }
}
