import { Inject, Injectable } from '@nestjs/common';
import { evaluateQuery, parseQuery, roleAllows, type ArtifactView, type CreateSavedViewInput, type QueryRecord, type SavedViewView, type UpdateSavedViewInput } from '@rm/domain';
import { DATABASE, json, type Database } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { ArtifactsService } from '../artifacts/artifacts.service';
import { forbidden, notFound, preconditionFailed, unprocessable } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

const RESULTS_SCAN_LIMIT = 5000;

@Injectable()
export class SavedViewsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly artifacts: ArtifactsService,
  ) {}

  private view(
    r: { id: string; document_id: string | null; name: string; owner_id: string; visibility: string; query: string; columns: unknown; version_number: number; created_at: Date; updated_at: Date; username: string },
    actorId: string,
  ): SavedViewView {
    return {
      id: r.id,
      name: r.name,
      documentId: r.document_id,
      visibility: r.visibility as 'private' | 'project',
      query: r.query,
      columns: (r.columns as string[] | null) ?? null,
      owner: { id: r.owner_id, username: r.username },
      mine: r.owner_id === actorId,
      versionNumber: r.version_number,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  private baseQuery() {
    return this.db.selectFrom('saved_views as v').innerJoin('users as u', 'u.id', 'v.owner_id').selectAll('v').select('u.username');
  }

  async list(ctx: ActorCtx, documentId?: string | null): Promise<SavedViewView[]> {
    let q = this.baseQuery()
      .where('v.project_id', '=', ctx.projectId)
      .where((eb) => eb.or([eb('v.owner_id', '=', ctx.actorId), eb('v.visibility', '=', 'project')]));
    q = documentId === undefined ? q : documentId === null ? q.where('v.document_id', 'is', null) : q.where('v.document_id', '=', documentId);
    const rows = await q.orderBy('v.name').execute();
    return rows.map((r) => this.view(r, ctx.actorId));
  }

  private async load(ctx: ProjectContext, id: string) {
    const r = await this.baseQuery().where('v.id', '=', id).where('v.project_id', '=', ctx.projectId).executeTakeFirst();
    if (!r) throw notFound(`saved view ${id}`);
    return r;
  }

  async get(ctx: ActorCtx, id: string): Promise<SavedViewView> {
    return this.view(await this.load(ctx, id), ctx.actorId);
  }

  async create(ctx: ActorCtx, input: CreateSavedViewInput): Promise<SavedViewView> {
    if (input.visibility === 'project' && !roleAllows(ctx.role, 'view.manage_project')) {
      throw forbidden(`role ${ctx.role} cannot share a view with the project (view.manage_project)`);
    }
    const id = await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('saved_views')
        .values({
          project_id: ctx.projectId,
          document_id: input.documentId ?? null,
          name: input.name,
          owner_id: ctx.actorId,
          visibility: input.visibility,
          query: input.query,
          columns: input.columns ? json(input.columns) : null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'saved_view.created',
        entityType: 'saved_view',
        entityId: row.id,
        after: { name: input.name, visibility: input.visibility, query: input.query },
      });
      return row.id;
    });
    return this.get(ctx, id);
  }

  async update(ctx: ActorCtx, id: string, expectedVersion: number, input: UpdateSavedViewInput): Promise<SavedViewView> {
    await this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('saved_views').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).forUpdate().executeTakeFirst();
      if (!r) throw notFound(`saved view ${id}`);
      if (r.version_number !== expectedVersion) throw preconditionFailed(`view ${id} is at version ${r.version_number}`, { currentVersion: r.version_number });
      const nextVisibility = input.visibility ?? r.visibility;
      if ((nextVisibility === 'project' || r.visibility === 'project') && r.owner_id !== ctx.actorId && !roleAllows(ctx.role, 'view.manage_project')) {
        throw forbidden('only the owner or a project admin/author can edit a shared view');
      }
      if (r.owner_id !== ctx.actorId && r.visibility !== 'project') throw forbidden('this is a private view of another user');
      await trx
        .updateTable('saved_views')
        .set({
          name: input.name ?? r.name,
          visibility: nextVisibility,
          query: input.query ?? r.query,
          columns: input.columns === undefined ? (r.columns === null ? null : json(r.columns)) : input.columns === null ? null : json(input.columns),
          version_number: r.version_number + 1,
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'saved_view.updated',
        entityType: 'saved_view',
        entityId: id,
        before: { name: r.name, query: r.query, visibility: r.visibility },
      });
    });
    return this.get(ctx, id);
  }

  async remove(ctx: ActorCtx, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('saved_views').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).forUpdate().executeTakeFirst();
      if (!r) throw notFound(`saved view ${id}`);
      if (r.owner_id !== ctx.actorId && !roleAllows(ctx.role, 'view.manage_project')) throw forbidden('only the owner or a project admin/author can delete this view');
      await trx.deleteFrom('saved_views').where('id', '=', id).execute();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'saved_view.deleted', entityType: 'saved_view', entityId: id, before: { name: r.name } });
    });
  }

  private async toRecord(a: ArtifactView, suspect: boolean): Promise<QueryRecord> {
    return { key: a.key, itemType: a.itemType, title: a.title, text: `${a.title} ${a.contentText}`, status: a.status, priority: a.priority, locked: a.locked, suspect, deleted: !!a.deletedAt, attributes: a.attributes };
  }

  /** Run a saved view's query (or an ad hoc one) against the project's live artifacts. */
  async results(ctx: ProjectContext, query: string): Promise<ArtifactView[]> {
    let node;
    try {
      node = parseQuery(query);
    } catch (e) {
      throw unprocessable(e instanceof Error ? e.message : 'invalid query');
    }
    const { items } = await this.artifacts.list(ctx, { limit: RESULTS_SCAN_LIMIT, offset: 0 });
    const suspectRows = await this.db
      .selectFrom('links as l')
      .innerJoin('artifacts as sa', 'sa.id', 'l.source_id')
      .innerJoin('artifacts as ta', 'ta.id', 'l.target_id')
      .select(['sa.key as skey', 'ta.key as tkey'])
      .where('l.project_id', '=', ctx.projectId)
      .where('l.deleted_at', 'is', null)
      .where('l.is_suspect', '=', true)
      .execute();
    const suspectKeys = new Set(suspectRows.flatMap((r) => [r.skey, r.tkey]));
    const matches: ArtifactView[] = [];
    for (const a of items) {
      const record = await this.toRecord(a, suspectKeys.has(a.key));
      if (evaluateQuery(node, record)) matches.push(a);
    }
    return matches;
  }
}
