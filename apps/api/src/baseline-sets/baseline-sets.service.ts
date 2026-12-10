import { Inject, Injectable } from '@nestjs/common';
import { canonicalJson, roleAllows, type BaselineSetView, type CreateBaselineSetInput, type SignatureRequestInput, type UpdateBaselineSetInput } from '@rm/domain';
import { DATABASE, type Database } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { SignaturesService } from '../signatures/signatures.service';
import { conflict, forbidden, notFound, preconditionFailed } from '../common/errors';
import { sha256 } from '../common/hash';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

@Injectable()
export class BaselineSetsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly signatures: SignaturesService,
  ) {}

  private async members(id: string) {
    const rows = await this.db
      .selectFrom('baseline_set_members as m')
      .innerJoin('baselines as b', 'b.id', 'm.baseline_id')
      .innerJoin('documents as d', 'd.id', 'm.document_id')
      .select(['b.id as baseline_id', 'b.name as baseline_name', 'd.id as document_id', 'd.title as document_title', 'b.node_count', 'b.link_count', 'b.snapshot_hash', 'b.created_at'])
      .where('m.baseline_set_id', '=', id)
      .orderBy('d.title')
      .execute();
    return rows.map((r) => ({
      baselineId: r.baseline_id,
      baselineName: r.baseline_name,
      documentId: r.document_id,
      documentTitle: r.document_title,
      nodeCount: r.node_count,
      linkCount: r.link_count,
      snapshotHash: r.snapshot_hash.trim(),
      createdAt: r.created_at.toISOString(),
    }));
  }

  private async view(r: { id: string; name: string; description: string | null; version_number: number; created_at: Date; created_by: string; username: string }): Promise<BaselineSetView> {
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      versionNumber: r.version_number,
      members: await this.members(r.id),
      createdAt: r.created_at.toISOString(),
      createdBy: { id: r.created_by, username: r.username },
    };
  }

  private baseQuery() {
    return this.db.selectFrom('baseline_sets as s').innerJoin('users as u', 'u.id', 's.created_by').selectAll('s').select('u.username');
  }

  async list(ctx: ProjectContext): Promise<BaselineSetView[]> {
    const rows = await this.baseQuery().where('s.project_id', '=', ctx.projectId).orderBy('s.created_at', 'desc').execute();
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async get(ctx: ProjectContext, id: string): Promise<BaselineSetView> {
    const r = await this.baseQuery().where('s.id', '=', id).where('s.project_id', '=', ctx.projectId).executeTakeFirst();
    if (!r) throw notFound(`baseline set ${id}`);
    return this.view(r);
  }

  async create(ctx: ActorCtx, input: CreateBaselineSetInput): Promise<BaselineSetView> {
    const id = await this.db.transaction().execute(async (trx) => {
      const baselines = await trx
        .selectFrom('baselines')
        .select(['id', 'document_id'])
        .where('project_id', '=', ctx.projectId)
        .where('id', 'in', input.baselineIds)
        .execute();
      if (baselines.length !== input.baselineIds.length) throw notFound('one or more baselines');
      const docs = new Set(baselines.map((b) => b.document_id));
      if (docs.size !== baselines.length) throw conflict('a baseline set may only have one baseline per document');
      const s = await trx
        .insertInto('baseline_sets')
        .values({ project_id: ctx.projectId, name: input.name, description: input.description ?? null, created_by: ctx.actorId })
        .returning('id')
        .executeTakeFirstOrThrow();
      for (const b of baselines) {
        await trx.insertInto('baseline_set_members').values({ baseline_set_id: s.id, baseline_id: b.id, document_id: b.document_id }).execute();
      }
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'baseline_set.created',
        entityType: 'baseline_set',
        entityId: s.id,
        after: { name: input.name, baselineIds: input.baselineIds },
      });
      return s.id;
    });
    return this.get(ctx, id);
  }

  async update(ctx: ActorCtx, id: string, expectedVersion: number, input: UpdateBaselineSetInput): Promise<BaselineSetView> {
    await this.db.transaction().execute(async (trx) => {
      const s = await trx.selectFrom('baseline_sets').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).forUpdate().executeTakeFirst();
      if (!s) throw notFound(`baseline set ${id}`);
      if (s.version_number !== expectedVersion) throw preconditionFailed(`baseline set ${id} is at version ${s.version_number}`, { currentVersion: s.version_number });
      const next = { name: input.name ?? s.name, description: input.description === undefined ? s.description : input.description };
      await trx.updateTable('baseline_sets').set({ ...next, version_number: s.version_number + 1 }).where('id', '=', id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'baseline_set.updated',
        entityType: 'baseline_set',
        entityId: id,
        before: { name: s.name, description: s.description },
        after: next,
      });
    });
    return this.get(ctx, id);
  }

  /** Electronic Signature on the set as a whole (Section 4.3), bound to every member baseline's snapshot hash. */
  async sign(ctx: ActorCtx, id: string, input: SignatureRequestInput): Promise<void> {
    if (!roleAllows(ctx.role, 'signature.create')) throw forbidden(`role ${ctx.role} cannot sign (signature.create)`);
    const view = await this.get(ctx, id);
    const entityHash = sha256(
      canonicalJson([...view.members].sort((a, b) => a.baselineId.localeCompare(b.baselineId)).map((m) => ({ baselineId: m.baselineId, snapshotHash: m.snapshotHash }))),
    );
    await this.db.transaction().execute((trx) =>
      this.signatures.sign(trx, {
        projectId: ctx.projectId,
        userId: ctx.actorId,
        meaning: input.meaning,
        entityType: 'baseline_set',
        entityId: id,
        entityHash,
        reauthToken: input.reauthToken,
        comment: input.comment,
      }),
    );
  }
}
