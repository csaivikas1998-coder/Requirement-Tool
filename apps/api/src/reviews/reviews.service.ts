import { Inject, Injectable } from '@nestjs/common';
import { canonicalJson, roleAllows, type CreateReviewPackageInput, type ReviewPackageView, type RespondReviewInput } from '@rm/domain';
import { DATABASE, json, type Database } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { SignaturesService } from '../signatures/signatures.service';
import { sha256 } from '../common/hash';
import { conflict, forbidden, notFound, unprocessable } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

@Injectable()
export class ReviewsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly signatures: SignaturesService,
  ) {}

  private async view(id: string, projectId: string): Promise<ReviewPackageView> {
    const p = await this.db
      .selectFrom('review_packages as p')
      .innerJoin('users as u', 'u.id', 'p.created_by')
      .selectAll('p')
      .select('u.username')
      .where('p.id', '=', id)
      .where('p.project_id', '=', projectId)
      .executeTakeFirst();
    if (!p) throw notFound(`review package ${id}`);
    const documentIds = p.document_ids as string[];
    const docs = documentIds.length
      ? await this.db.selectFrom('documents').select(['id', 'title']).where('id', 'in', documentIds).execute()
      : [];
    const baselineSet = p.baseline_set_id
      ? await this.db.selectFrom('baseline_sets').select(['id', 'name']).where('id', '=', p.baseline_set_id).executeTakeFirst()
      : null;
    const reviewers = await this.db
      .selectFrom('review_package_reviewers as r')
      .innerJoin('users as u', 'u.id', 'r.user_id')
      .select(['r.user_id', 'u.username', 'u.display_name', 'r.status', 'r.comment', 'r.responded_at', 'r.signature_id'])
      .where('r.review_package_id', '=', id)
      .orderBy('u.username')
      .execute();
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      documents: docs,
      baselineSet: baselineSet ?? null,
      status: p.status as 'open' | 'closed',
      dueAt: p.due_at ? p.due_at.toISOString() : null,
      reviewers: reviewers.map((r) => ({
        user: { id: r.user_id, username: r.username, displayName: r.display_name },
        status: r.status as 'pending' | 'approved' | 'changes_requested',
        comment: r.comment,
        respondedAt: r.responded_at ? r.responded_at.toISOString() : null,
        signatureId: r.signature_id,
      })),
      createdAt: p.created_at.toISOString(),
      createdBy: { id: p.created_by, username: p.username },
      closedAt: p.closed_at ? p.closed_at.toISOString() : null,
    };
  }

  async list(ctx: ProjectContext): Promise<ReviewPackageView[]> {
    const rows = await this.db.selectFrom('review_packages').select('id').where('project_id', '=', ctx.projectId).orderBy('created_at', 'desc').execute();
    return Promise.all(rows.map((r) => this.view(r.id, ctx.projectId)));
  }

  async get(ctx: ProjectContext, id: string): Promise<ReviewPackageView> {
    return this.view(id, ctx.projectId);
  }

  async create(ctx: ActorCtx, input: CreateReviewPackageInput): Promise<ReviewPackageView> {
    const id = await this.db.transaction().execute(async (trx) => {
      if (input.documentIds.length) {
        const docs = await trx.selectFrom('documents').select('id').where('project_id', '=', ctx.projectId).where('id', 'in', input.documentIds).execute();
        if (docs.length !== input.documentIds.length) throw notFound('one or more documents');
      }
      if (input.baselineSetId) {
        const set = await trx.selectFrom('baseline_sets').select('id').where('project_id', '=', ctx.projectId).where('id', '=', input.baselineSetId).executeTakeFirst();
        if (!set) throw notFound(`baseline set ${input.baselineSetId}`);
      }
      const reviewers = await trx
        .selectFrom('project_members as m')
        .innerJoin('users as u', 'u.id', 'm.user_id')
        .select(['u.id', 'u.username'])
        .where('m.project_id', '=', ctx.projectId)
        .where('u.username', 'in', input.reviewerUsernames)
        .execute();
      const missing = input.reviewerUsernames.filter((u) => !reviewers.some((r) => r.username === u));
      if (missing.length) throw unprocessable(`not project members: ${missing.join(', ')}`);
      const p = await trx
        .insertInto('review_packages')
        .values({
          project_id: ctx.projectId,
          name: input.name,
          description: input.description ?? null,
          document_ids: json(input.documentIds),
          baseline_set_id: input.baselineSetId ?? null,
          due_at: input.dueAt ? new Date(input.dueAt) : null,
          created_by: ctx.actorId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      for (const r of reviewers) {
        await trx.insertInto('review_package_reviewers').values({ review_package_id: p.id, user_id: r.id }).execute();
      }
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'review_package.created',
        entityType: 'review_package',
        entityId: p.id,
        after: { name: input.name, documentIds: input.documentIds, baselineSetId: input.baselineSetId ?? null, reviewers: input.reviewerUsernames },
      });
      return p.id;
    });
    return this.view(id, ctx.projectId);
  }

  /** A reviewer's one response: "approved" (signed, meaning "Reviewed") or "changes_requested". */
  async respond(ctx: ActorCtx, id: string, input: RespondReviewInput): Promise<ReviewPackageView> {
    await this.db.transaction().execute(async (trx) => {
      const p = await trx.selectFrom('review_packages').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).forUpdate().executeTakeFirst();
      if (!p) throw notFound(`review package ${id}`);
      if (p.status !== 'open') throw conflict(`review package ${id} is closed`);
      const reviewer = await trx
        .selectFrom('review_package_reviewers')
        .selectAll()
        .where('review_package_id', '=', id)
        .where('user_id', '=', ctx.actorId)
        .forUpdate()
        .executeTakeFirst();
      if (!reviewer) throw forbidden('you are not a reviewer on this package');
      let signatureId: string | null = null;
      if (input.decision === 'approved') {
        if (!roleAllows(ctx.role, 'signature.create')) throw forbidden(`role ${ctx.role} cannot sign (signature.create)`);
        const entityHash = sha256(canonicalJson({ packageId: id, documentIds: p.document_ids, baselineSetId: p.baseline_set_id }));
        signatureId = await this.signatures.sign(trx, {
          projectId: ctx.projectId,
          userId: ctx.actorId,
          meaning: 'Reviewed',
          entityType: 'review_package',
          entityId: id,
          entityHash,
          reauthToken: input.reauthToken!,
          comment: input.comment,
        });
      }
      await trx
        .updateTable('review_package_reviewers')
        .set({ status: input.decision, comment: input.comment ?? null, signature_id: signatureId, responded_at: new Date() })
        .where('review_package_id', '=', id)
        .where('user_id', '=', ctx.actorId)
        .execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'review_package.responded',
        entityType: 'review_package',
        entityId: id,
        after: { decision: input.decision, comment: input.comment ?? null },
      });
    });
    return this.view(id, ctx.projectId);
  }

  async close(ctx: ActorCtx, id: string, reason?: string): Promise<ReviewPackageView> {
    await this.db.transaction().execute(async (trx) => {
      const p = await trx.selectFrom('review_packages').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).forUpdate().executeTakeFirst();
      if (!p) throw notFound(`review package ${id}`);
      if (p.status !== 'open') throw conflict(`review package ${id} is already closed`);
      const pending = await trx
        .selectFrom('review_package_reviewers')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('review_package_id', '=', id)
        .where('status', '=', 'pending')
        .executeTakeFirstOrThrow();
      if (Number(pending.n) > 0) throw conflict(`${pending.n} reviewer(s) have not yet responded`);
      await trx.updateTable('review_packages').set({ status: 'closed', closed_at: new Date(), closed_by: ctx.actorId }).where('id', '=', id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'review_package.closed',
        entityType: 'review_package',
        entityId: id,
        reason,
      });
    });
    return this.view(id, ctx.projectId);
  }
}
