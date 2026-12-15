import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'kysely';
import {
  CreateWebhookSchema,
  eventMatches,
  type CreateWebhookInput,
  type CreatedWebhookView,
  type UpdateWebhookInput,
  type WebhookDeliveryView,
  type WebhookPayload,
  type WebhookView,
} from '@rm/domain';
import { APP_CONFIG, type AppConfig } from '../config';
import { DATABASE, type Database } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { notFound, preconditionFailed } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

const BATCH = 100;
const ATTEMPTS = 3;
const TIMEOUT_MS = 5000;

export function signBody(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

/**
 * Outgoing webhooks. The audit log is the outbox: each hook remembers the last
 * audit sequence number it delivered, so only committed events go out, in order,
 * and nothing is lost if the API restarts. Each call is signed with HMAC-SHA256.
 */
@Injectable()
export class WebhooksService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Webhooks');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.WEBHOOK_POLL_MS > 0) {
      this.timer = setInterval(() => void this.deliverPending().catch((e) => this.log.warn(`delivery round failed: ${(e as Error).message}`)), this.config.WEBHOOK_POLL_MS);
      this.timer.unref();
    }
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  // ------------------------------------------------------------------ admin

  private async lastDeliveries(ids: string[]): Promise<Map<string, WebhookDeliveryView>> {
    const out = new Map<string, WebhookDeliveryView>();
    if (!ids.length) return out;
    const rows = await sql<{ id: string; webhook_id: string; audit_seq: number; event: string; ok: boolean; status_code: number | null; error: string | null; attempts: number; delivered_at: Date }>`
      SELECT DISTINCT ON (webhook_id) * FROM webhook_deliveries WHERE webhook_id = ANY(${ids}::uuid[]) ORDER BY webhook_id, delivered_at DESC`.execute(this.db);
    for (const r of rows.rows) out.set(r.webhook_id, this.deliveryView(r));
    return out;
  }

  private deliveryView(r: { id: string; audit_seq: number; event: string; ok: boolean; status_code: number | null; error: string | null; attempts: number; delivered_at: Date }): WebhookDeliveryView {
    return { id: r.id, auditSeq: Number(r.audit_seq), event: r.event, ok: r.ok, statusCode: r.status_code, error: r.error, attempts: r.attempts, deliveredAt: r.delivered_at.toISOString() };
  }

  async list(ctx: ProjectContext): Promise<WebhookView[]> {
    const rows = await this.db.selectFrom('webhooks').selectAll().where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).orderBy('created_at').execute();
    const last = await this.lastDeliveries(rows.map((r) => r.id));
    return rows.map((r) => ({ id: r.id, url: r.url, events: r.events, active: r.active, versionNumber: r.version_number, createdAt: r.created_at.toISOString(), lastDelivery: last.get(r.id) ?? null }));
  }

  async deliveries(ctx: ProjectContext, id: string): Promise<WebhookDeliveryView[]> {
    await this.load(ctx, id);
    const rows = await this.db.selectFrom('webhook_deliveries').selectAll().where('webhook_id', '=', id).orderBy('delivered_at', 'desc').limit(100).execute();
    return rows.map((r) => this.deliveryView(r));
  }

  private async load(ctx: ProjectContext, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound(`webhook ${id}`);
    const w = await this.db.selectFrom('webhooks').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!w) throw notFound(`webhook ${id}`);
    return w;
  }

  async create(ctx: ActorCtx, raw: CreateWebhookInput): Promise<CreatedWebhookView> {
    const input = CreateWebhookSchema.parse(raw);
    const secret = input.secret ?? randomBytes(24).toString('hex');
    const id = await this.db.transaction().execute(async (trx) => {
      // Start after everything that already happened: a new hook only sees new events.
      const top = await trx.selectFrom('audit_events').select((eb) => eb.fn.max('seq').as('s')).where('project_id', '=', ctx.projectId).executeTakeFirst();
      const w = await trx
        .insertInto('webhooks')
        .values({ project_id: ctx.projectId, url: input.url, secret, events: input.events, active: input.active, last_seq: Number(top?.s ?? 0), created_by: ctx.actorId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'webhook.created', entityType: 'webhook', entityId: w.id, after: { url: input.url, events: input.events, active: input.active } });
      return w.id;
    });
    const [view] = (await this.list(ctx)).filter((w) => w.id === id);
    return { ...view!, secret };
  }

  async update(ctx: ActorCtx, id: string, expected: number, input: UpdateWebhookInput): Promise<WebhookView> {
    await this.db.transaction().execute(async (trx) => {
      const w = await trx.selectFrom('webhooks').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
      if (!w) throw notFound(`webhook ${id}`);
      if (w.version_number !== expected) throw preconditionFailed(`webhook changed (now version ${w.version_number})`, { currentVersion: w.version_number });
      const next = { url: input.url ?? w.url, events: input.events ?? w.events, active: input.active ?? w.active };
      await trx.updateTable('webhooks').set({ ...next, version_number: w.version_number + 1, updated_at: new Date() }).where('id', '=', id).execute();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'webhook.updated', entityType: 'webhook', entityId: id, before: { url: w.url, events: w.events, active: w.active }, after: next });
    });
    return (await this.list(ctx)).find((w) => w.id === id)!;
  }

  async remove(ctx: ActorCtx, id: string, reason: string | undefined): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const w = await trx.selectFrom('webhooks').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
      if (!w) throw notFound(`webhook ${id}`);
      await trx.updateTable('webhooks').set({ deleted_at: new Date(), deleted_by: ctx.actorId, active: false }).where('id', '=', id).execute();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'webhook.deleted', entityType: 'webhook', entityId: id, before: { url: w.url }, reason: reason ?? null });
    });
  }

  /** Send a `ping` right away, to check the receiving end. Not part of the event stream. */
  async ping(ctx: ProjectContext, id: string): Promise<WebhookDeliveryView> {
    const w = await this.load(ctx, id);
    const payload: WebhookPayload = {
      id: `${ctx.projectKey}:ping:${Date.now()}`,
      event: 'ping',
      project: ctx.projectKey,
      seq: 0,
      occurredAt: new Date().toISOString(),
      actor: { username: 'system' },
      entity: { type: 'webhook', id, uri: null },
      before: null,
      after: { url: w.url, events: w.events },
      reason: null,
    };
    const res = await this.send(w.url, w.secret, payload);
    const row = await this.db
      .insertInto('webhook_deliveries')
      .values({ webhook_id: id, audit_seq: 0, event: 'ping', ok: res.ok, status_code: res.status, error: res.error, attempts: res.attempts })
      .returningAll()
      .executeTakeFirstOrThrow();
    return this.deliveryView(row);
  }

  // ------------------------------------------------------------------ delivery

  private entityUri(projectKey: string, type: string, id: string): string | null {
    const base = this.config.PUBLIC_BASE_URL?.replace(/\/$/, '') ?? '';
    const p = `${base}/api/v1/projects/${projectKey}`;
    switch (type) {
      case 'artifact':
        return `${p}/artifacts/${id}`;
      case 'document':
        return `${p}/documents/${id}`;
      case 'link':
        return `${p}/links/${id}`;
      case 'baseline':
        return `${p}/baselines/${id}`;
      case 'test_run':
        return `${p}/test-runs/${id}`;
      default:
        return null;
    }
  }

  private async send(url: string, secret: string, payload: WebhookPayload): Promise<{ ok: boolean; status: number | null; error: string | null; attempts: number }> {
    const body = JSON.stringify(payload);
    let last: { ok: boolean; status: number | null; error: string | null } = { ok: false, status: null, error: null };
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const r = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'rm-platform-webhooks/1',
            'X-RM-Event': payload.event,
            'X-RM-Delivery': payload.id,
            'X-RM-Signature-256': signBody(secret, body),
          },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
          redirect: 'manual',
        });
        last = { ok: r.ok, status: r.status, error: r.ok ? null : `HTTP ${r.status}` };
        if (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 429)) return { ...last, attempts: attempt };
      } catch (e) {
        last = { ok: false, status: null, error: (e as Error).message.slice(0, 500) };
      }
      if (attempt < ATTEMPTS) await new Promise((res) => setTimeout(res, 200 * attempt));
    }
    return { ...last, attempts: ATTEMPTS };
  }

  /**
   * One delivery round: for each active hook, send the audit events after its
   * cursor that match its patterns, record each attempt, and move the cursor.
   * A hook row is locked (SKIP LOCKED) so two API instances never double-send.
   */
  async deliverPending(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let sent = 0;
    try {
      const hooks = await this.db.selectFrom('webhooks').select('id').where('active', '=', true).where('deleted_at', 'is', null).execute();
      for (const h of hooks) {
        sent += await this.db.transaction().execute(async (trx) => {
          const w = await trx
            .selectFrom('webhooks as w')
            .innerJoin('projects as p', 'p.id', 'w.project_id')
            .select(['w.id', 'w.url', 'w.secret', 'w.events', 'w.last_seq', 'w.project_id', 'p.key as project_key'])
            .where('w.id', '=', h.id)
            .where('w.active', '=', true)
            .forUpdate('w')
            .skipLocked()
            .executeTakeFirst();
          if (!w) return 0;
          const events = await trx
            .selectFrom('audit_events as e')
            .innerJoin('users as u', 'u.id', 'e.actor_id')
            .select(['e.seq', 'e.occurred_at', 'e.action', 'e.entity_type', 'e.entity_id', 'e.before', 'e.after', 'e.reason', 'u.username'])
            .where('e.project_id', '=', w.project_id)
            .where('e.seq', '>', w.last_seq as never)
            .orderBy('e.seq')
            .limit(BATCH)
            .execute();
          let n = 0;
          let cursor = Number(w.last_seq);
          for (const e of events) {
            cursor = Number(e.seq);
            if (!eventMatches(w.events, e.action)) continue;
            const payload: WebhookPayload = {
              id: `${w.project_key}:${e.seq}`,
              event: e.action,
              project: w.project_key,
              seq: Number(e.seq),
              occurredAt: e.occurred_at.toISOString(),
              actor: { username: e.username },
              entity: { type: e.entity_type, id: e.entity_id, uri: this.entityUri(w.project_key, e.entity_type, e.entity_id) },
              before: e.before,
              after: e.after,
              reason: e.reason,
            };
            const res = await this.send(w.url, w.secret, payload);
            await trx.insertInto('webhook_deliveries').values({ webhook_id: w.id, audit_seq: Number(e.seq), event: e.action, ok: res.ok, status_code: res.status, error: res.error, attempts: res.attempts }).execute();
            n++;
          }
          if (cursor !== Number(w.last_seq)) await trx.updateTable('webhooks').set({ last_seq: cursor }).where('id', '=', w.id).execute();
          return n;
        });
      }
    } finally {
      this.running = false;
    }
    return sent;
  }
}
