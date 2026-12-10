import { Inject, Injectable } from '@nestjs/common';
import { roleAllows, type CommentEntityType, type CommentView, type CreateCommentInput } from '@rm/domain';
import { DATABASE, type Database } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { forbidden, notFound } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

interface Row {
  id: string;
  entity_type: string;
  entity_id: string;
  parent_comment_id: string | null;
  body: string;
  resolved_at: Date | null;
  resolved_by: string | null;
  created_at: Date;
  created_by: string;
  deleted_at: Date | null;
  username: string;
  display_name: string | null;
  email: string | null;
  resolver_username: string | null;
}

@Injectable()
export class CommentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  private view(r: Row): CommentView {
    return {
      id: r.id,
      entityType: r.entity_type as CommentEntityType,
      entityId: r.entity_id,
      parentCommentId: r.parent_comment_id,
      body: r.body,
      resolvedAt: r.resolved_at ? r.resolved_at.toISOString() : null,
      resolvedBy: r.resolved_by ? { id: r.resolved_by, username: r.resolver_username! } : null,
      createdAt: r.created_at.toISOString(),
      createdBy: { id: r.created_by, username: r.username, displayName: r.display_name, email: r.email },
      deletedAt: r.deleted_at ? r.deleted_at.toISOString() : null,
    };
  }

  private baseQuery() {
    return this.db
      .selectFrom('comments as c')
      .innerJoin('users as u', 'u.id', 'c.created_by')
      .leftJoin('users as r', 'r.id', 'c.resolved_by')
      .selectAll('c')
      .select(['u.username', 'u.display_name', 'u.email', 'r.username as resolver_username']);
  }

  async list(ctx: ProjectContext, entityType: CommentEntityType, entityId: string): Promise<CommentView[]> {
    const rows = await this.baseQuery()
      .where('c.project_id', '=', ctx.projectId)
      .where('c.entity_type', '=', entityType)
      .where('c.entity_id', '=', entityId)
      .orderBy('c.created_at', 'asc')
      .execute();
    return rows.map((r) => this.view(r));
  }

  async create(ctx: ActorCtx, input: CreateCommentInput): Promise<CommentView> {
    const c = await this.db.transaction().execute(async (trx) => {
      if (input.parentCommentId) {
        const parent = await trx.selectFrom('comments').select('id').where('id', '=', input.parentCommentId).where('project_id', '=', ctx.projectId).executeTakeFirst();
        if (!parent) throw notFound(`comment ${input.parentCommentId}`);
      }
      const row = await trx
        .insertInto('comments')
        .values({
          project_id: ctx.projectId,
          entity_type: input.entityType,
          entity_id: input.entityId,
          parent_comment_id: input.parentCommentId ?? null,
          body: input.body,
          created_by: ctx.actorId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'comment.created',
        entityType: 'comment',
        entityId: row.id,
        after: { entityType: input.entityType, entityId: input.entityId, body: input.body },
      });
      return row.id;
    });
    return (await this.list(ctx, input.entityType, input.entityId)).find((x) => x.id === c)!;
  }

  private async load(ctx: ProjectContext, id: string) {
    const row = await this.baseQuery().where('c.id', '=', id).where('c.project_id', '=', ctx.projectId).executeTakeFirst();
    if (!row) throw notFound(`comment ${id}`);
    return row;
  }

  async resolve(ctx: ActorCtx, id: string, resolved: boolean): Promise<CommentView> {
    await this.db.transaction().execute(async (trx) => {
      const row = await this.load(ctx, id);
      await trx
        .updateTable('comments')
        .set({ resolved_at: resolved ? new Date() : null, resolved_by: resolved ? ctx.actorId : null })
        .where('id', '=', id)
        .execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: resolved ? 'comment.resolved' : 'comment.reopened',
        entityType: 'comment',
        entityId: id,
        before: { resolvedAt: row.resolved_at?.toISOString() ?? null },
      });
    });
    return this.view(await this.load(ctx, id));
  }

  async remove(ctx: ActorCtx, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const row = await this.load(ctx, id);
      if (row.created_by !== ctx.actorId && !roleAllows(ctx.role, 'project.manage')) {
        throw forbidden('only the author or a project admin can delete a comment');
      }
      await trx.updateTable('comments').set({ deleted_at: new Date(), deleted_by: ctx.actorId }).where('id', '=', id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'comment.deleted',
        entityType: 'comment',
        entityId: id,
        before: { body: row.body },
        reason,
      });
    });
  }
}
