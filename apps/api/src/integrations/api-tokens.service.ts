import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { API_TOKEN_PREFIX, CreateApiTokenSchema, type ApiTokenView, type CreateApiTokenInput, type CreatedApiTokenView } from '@rm/domain';
import { DATABASE, type Database } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { sha256 } from '../common/hash';
import { conflict, notFound } from '../common/errors';
import type { ProjectContext } from '../access/access.service';
import type { CurrentUser } from '../auth/auth.guard';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

export const TOKEN_SUBJECT_PREFIX = 'rm:token:';

/**
 * Project API tokens, for CI pipelines and scripts. Each token is its own service
 * user and a member of exactly one project, so every request it makes goes through
 * the same RBAC and shows up in the audit log under the token's name.
 */
@Injectable()
export class ApiTokensService {
  private readonly lastTouched = new Map<string, number>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  private baseQuery() {
    return this.db
      .selectFrom('api_tokens as t')
      .innerJoin('users as su', 'su.id', 't.user_id')
      .innerJoin('users as cu', 'cu.id', 't.created_by')
      .selectAll('t')
      .select(['su.username as token_username', 'cu.username as creator']);
  }

  private view(r: { id: string; name: string; role: string; token_prefix: string; token_username: string; expires_at: Date | null; last_used_at: Date | null; created_at: Date; created_by: string; creator: string; revoked_at: Date | null }): ApiTokenView {
    return {
      id: r.id,
      name: r.name,
      role: r.role as ApiTokenView['role'],
      tokenPrefix: r.token_prefix,
      username: r.token_username,
      expiresAt: r.expires_at?.toISOString() ?? null,
      lastUsedAt: r.last_used_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
      createdBy: { id: r.created_by, username: r.creator },
      revokedAt: r.revoked_at?.toISOString() ?? null,
    };
  }

  async list(ctx: ProjectContext): Promise<ApiTokenView[]> {
    const rows = await this.baseQuery().where('t.project_id', '=', ctx.projectId).orderBy('t.created_at', 'desc').execute();
    return rows.map((r) => this.view(r));
  }

  async create(ctx: ActorCtx, raw: CreateApiTokenInput): Promise<CreatedApiTokenView> {
    const input = CreateApiTokenSchema.parse(raw);
    const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const id = await this.db.transaction().execute(async (trx) => {
      const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'token';
      const tokenId = (await trx.selectNoFrom((eb) => eb.fn<string>('gen_random_uuid', []).as('id')).executeTakeFirstOrThrow()).id;
      const user = await trx
        .insertInto('users')
        .values({ subject: `${TOKEN_SUBJECT_PREFIX}${tokenId}`, username: `token:${ctx.projectKey.toLowerCase()}:${slug}`, display_name: `API token "${input.name}"`, email: null })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx.insertInto('project_members').values({ project_id: ctx.projectId, user_id: user.id, role: input.role, granted_by: ctx.actorId }).execute();
      const expiresAt = input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null;
      await trx
        .insertInto('api_tokens')
        .values({
          id: tokenId,
          project_id: ctx.projectId,
          user_id: user.id,
          name: input.name,
          token_prefix: token.slice(0, API_TOKEN_PREFIX.length + 6),
          token_hash: sha256(token),
          role: input.role,
          expires_at: expiresAt,
          created_by: ctx.actorId,
        })
        .execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'api_token.created',
        entityType: 'api_token',
        entityId: tokenId,
        after: { name: input.name, role: input.role, expiresAt: expiresAt?.toISOString() ?? null },
      });
      return tokenId;
    });
    const r = await this.baseQuery().where('t.id', '=', id).executeTakeFirstOrThrow();
    return { ...this.view(r), token };
  }

  async revoke(ctx: ActorCtx, id: string, reason: string | undefined): Promise<ApiTokenView> {
    await this.db.transaction().execute(async (trx) => {
      const t = await trx.selectFrom('api_tokens').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).forUpdate().executeTakeFirst();
      if (!t) throw notFound(`API token ${id}`);
      if (t.revoked_at) throw conflict('this token is already revoked');
      const now = new Date();
      await trx.updateTable('api_tokens').set({ revoked_at: now, revoked_by: ctx.actorId }).where('id', '=', id).execute();
      await trx.deleteFrom('project_members').where('project_id', '=', ctx.projectId).where('user_id', '=', t.user_id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'api_token.revoked',
        entityType: 'api_token',
        entityId: id,
        before: { name: t.name, role: t.role },
        after: { revokedAt: now.toISOString() },
        reason: reason ?? null,
      });
    });
    const r = await this.baseQuery().where('t.id', '=', id).executeTakeFirstOrThrow();
    return this.view(r);
  }

  /** The service user behind a valid, unrevoked, unexpired token; null otherwise. */
  async authenticate(token: string): Promise<CurrentUser | null> {
    const r = await this.db
      .selectFrom('api_tokens as t')
      .innerJoin('users as u', 'u.id', 't.user_id')
      .innerJoin('projects as p', 'p.id', 't.project_id')
      .select(['t.id', 't.expires_at', 'u.id as user_id', 'u.subject', 'u.username', 'u.display_name'])
      .where('t.token_hash', '=', sha256(token))
      .where('t.revoked_at', 'is', null)
      .where('p.deleted_at', 'is', null)
      .executeTakeFirst();
    if (!r || (r.expires_at && r.expires_at.getTime() <= Date.now())) return null;
    const last = this.lastTouched.get(r.id) ?? 0;
    if (Date.now() - last > 60_000) {
      this.lastTouched.set(r.id, Date.now());
      await this.db.updateTable('api_tokens').set({ last_used_at: new Date() }).where('id', '=', r.id).execute();
    }
    return { id: r.user_id, subject: r.subject, username: r.username, displayName: r.display_name, email: null };
  }
}
