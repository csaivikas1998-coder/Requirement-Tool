import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { canonicalJson, type AuditEventView, type AuditVerifyView } from '@rm/domain';
import { DATABASE, json, type Database, type Tx } from '../db/database';
import { sha256 } from '../common/hash';

export const GENESIS_HASH = '0'.repeat(64);

export type AuditAction =
  | 'project.created'
  | 'project.updated'
  | 'member.set'
  | 'member.removed'
  | 'item_type.created'
  | 'item_type.updated'
  | 'artifact.created'
  | 'artifact.updated'
  | 'artifact.deleted'
  | 'artifact.renumbered'
  | 'document.created'
  | 'document.updated'
  | 'document.deleted'
  | 'document.node_added'
  | 'document.node_moved'
  | 'document.node_removed'
  | 'link_type.created'
  | 'link_type.updated'
  | 'link.created'
  | 'link.deleted'
  | 'link.suspect_flagged'
  | 'link.suspect_cleared'
  | 'baseline.created'
  | 'comment.created'
  | 'comment.resolved'
  | 'comment.reopened'
  | 'comment.deleted'
  | 'signature.created'
  | 'review_package.created'
  | 'review_package.responded'
  | 'review_package.closed'
  | 'baseline_set.created'
  | 'baseline_set.updated'
  | 'evidence.created'
  | 'evidence.deleted'
  | 'evidence_connector.set'
  | 'saved_view.created'
  | 'saved_view.updated'
  | 'saved_view.deleted'
  | 'test_run.created'
  | 'test_run.results_recorded'
  | 'test_run.closed'
  | 'api_token.created'
  | 'api_token.revoked'
  | 'webhook.created'
  | 'webhook.updated'
  | 'webhook.deleted'
  | 'git_integration.set'
  | 'external_ref.created'
  | 'external_ref.deleted'
  | 'interchange.imported'
  | 'feature.created'
  | 'feature.updated'
  | 'variant.created'
  | 'variant.updated'
  | 'variant.deleted'
  | 'document.branched'
  | 'branch.synced';

export interface AuditInput {
  projectId: string;
  actorId: string;
  action: AuditAction;
  entityType:
    | 'project'
    | 'member'
    | 'item_type'
    | 'artifact'
    | 'document'
    | 'document_node'
    | 'link_type'
    | 'link'
    | 'baseline'
    | 'comment'
    | 'signature'
    | 'review_package'
    | 'baseline_set'
    | 'evidence_link'
    | 'evidence_connector'
    | 'saved_view'
    | 'test_run'
    | 'api_token'
    | 'webhook'
    | 'git_integration'
    | 'external_ref'
    | 'feature'
    | 'variant';
  entityId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

interface HashedFields {
  projectId: string;
  seq: number;
  occurredAt: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  reason: string | null;
}

export function auditHash(prevHash: string, e: HashedFields): string {
  return sha256(`${prevHash}\n${canonicalJson(e)}`);
}

/** Normalise to plain JSON so the hashed value equals what JSONB stores and returns. */
const plain = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

@Injectable()
export class AuditService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * Append an event to the project's hash chain. Must be called inside the same
   * transaction as the change it records, so the change and its audit entry
   * commit or roll back together.
   */
  async append(trx: Tx, input: AuditInput): Promise<void> {
    // Serialise appends per project so seq and prev_hash form a single chain.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.projectId}::text, 42))`.execute(trx);
    const last = await trx
      .selectFrom('audit_events')
      .select(['seq', 'hash'])
      .where('project_id', '=', input.projectId)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst();
    const fields: HashedFields = {
      projectId: input.projectId,
      seq: last ? Number(last.seq) + 1 : 1,
      occurredAt: new Date().toISOString(),
      actorId: input.actorId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      before: plain(input.before),
      after: plain(input.after),
      reason: input.reason ?? null,
    };
    const prevHash = last?.hash ?? GENESIS_HASH;
    await trx
      .insertInto('audit_events')
      .values({
        project_id: fields.projectId,
        seq: fields.seq,
        occurred_at: fields.occurredAt,
        actor_id: fields.actorId,
        action: fields.action,
        entity_type: fields.entityType,
        entity_id: fields.entityId,
        before: fields.before === null ? null : json(fields.before),
        after: fields.after === null ? null : json(fields.after),
        reason: fields.reason,
        prev_hash: prevHash,
        hash: auditHash(prevHash, fields),
      })
      .execute();
  }

  async list(
    projectId: string,
    filter: { entityType?: string; entityId?: string; limit: number; offset: number },
  ): Promise<{ items: AuditEventView[]; total: number }> {
    let q = this.db.selectFrom('audit_events as e').where('e.project_id', '=', projectId);
    if (filter.entityType) q = q.where('e.entity_type', '=', filter.entityType);
    if (filter.entityId) q = q.where('e.entity_id', '=', filter.entityId);
    const total = await q.select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
    const rows = await q
      .innerJoin('users as u', 'u.id', 'e.actor_id')
      .selectAll('e')
      .select(['u.username', 'u.display_name', 'u.email'])
      .orderBy('e.seq', 'desc')
      .limit(filter.limit)
      .offset(filter.offset)
      .execute();
    return {
      total: Number(total.n),
      items: rows.map((r) => ({
        id: r.id,
        seq: Number(r.seq),
        occurredAt: r.occurred_at.toISOString(),
        actor: { id: r.actor_id, username: r.username, displayName: r.display_name, email: r.email },
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        before: r.before,
        after: r.after,
        reason: r.reason,
        hash: r.hash,
      })),
    };
  }

  /** Recompute the whole chain. Any edited, removed or reordered event breaks it. */
  async verify(projectId: string): Promise<AuditVerifyView> {
    let prev = GENESIS_HASH;
    let expectedSeq = 1;
    let checked = 0;
    const batch = 1000;
    for (;;) {
      const rows = await this.db
        .selectFrom('audit_events')
        .selectAll()
        .where('project_id', '=', projectId)
        .where('seq', '>=', expectedSeq as never)
        .orderBy('seq', 'asc')
        .limit(batch)
        .execute();
      for (const r of rows) {
        const seq = Number(r.seq);
        const recomputed = auditHash(prev, {
          projectId: r.project_id,
          seq,
          occurredAt: r.occurred_at.toISOString(),
          actorId: r.actor_id,
          action: r.action,
          entityType: r.entity_type,
          entityId: r.entity_id,
          before: r.before ?? null,
          after: r.after ?? null,
          reason: r.reason,
        });
        if (seq !== expectedSeq || r.prev_hash !== prev || r.hash !== recomputed) {
          return { ok: false, checked, firstBrokenSeq: expectedSeq, headHash: null };
        }
        prev = r.hash;
        expectedSeq++;
        checked++;
      }
      if (rows.length < batch) break;
    }
    return { ok: true, checked, firstBrokenSeq: null, headHash: checked ? prev : null };
  }
}
