import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  keysInText,
  type CreateExternalRefInput,
  type ExternalRefKind,
  type ExternalRefView,
  type GitIntegrationView,
  type GitPushResultView,
  type SetGitIntegrationInput,
} from '@rm/domain';
import { DATABASE, liveFirst, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { SYSTEM_SUBJECT } from '../links/link-types.service';
import { notFound, unauthorized } from '../common/errors';
import type { ProjectContext } from '../access/access.service';
import { TOKEN_SUBJECT_PREFIX } from './api-tokens.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

interface RefRow {
  id: string;
  artifact_key: string;
  kind: string;
  url: string;
  ref: string | null;
  title: string | null;
  source: string;
  created_at: Date;
  created_by: string;
  username: string;
}

interface Commit {
  id?: string;
  message?: string;
  url?: string;
}

/**
 * Links from an item to code and delivery: commits, pull requests, CI builds and
 * tickets. Git hosts add them automatically through the push webhook whenever a
 * commit message or PR mentions an item ID (for example "SYS-0042").
 */
@Injectable()
export class ExternalRefsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  private view(r: RefRow): ExternalRefView {
    return {
      id: r.id,
      artifactKey: r.artifact_key,
      kind: r.kind as ExternalRefKind,
      url: r.url,
      ref: r.ref,
      title: r.title,
      source: r.source as ExternalRefView['source'],
      createdAt: r.created_at.toISOString(),
      createdBy: { id: r.created_by, username: r.username },
    };
  }

  private query() {
    return this.db
      .selectFrom('external_refs as x')
      .innerJoin('artifacts as a', 'a.id', 'x.artifact_id')
      .innerJoin('users as u', 'u.id', 'x.created_by')
      .select(['x.id', 'a.key as artifact_key', 'x.kind', 'x.url', 'x.ref', 'x.title', 'x.source', 'x.created_at', 'x.created_by', 'u.username'])
      .where('x.deleted_at', 'is', null);
  }

  async list(ctx: ProjectContext, artifactKey?: string): Promise<ExternalRefView[]> {
    let q = this.query().where('x.project_id', '=', ctx.projectId);
    if (artifactKey) q = q.where('a.key', '=', artifactKey);
    const rows = await q.orderBy('x.created_at', 'desc').limit(500).execute();
    return rows.map((r) => this.view(r));
  }

  /** Insert unless the same (item, kind, url) is already there. Returns the new id or null. */
  private async add(trx: Tx, ctx: ActorCtx, artifact: { id: string; key: string }, ref: { kind: ExternalRefKind; url: string; ref?: string | null; title?: string | null }, source: string): Promise<string | null> {
    const row = await trx
      .insertInto('external_refs')
      .values({ project_id: ctx.projectId, artifact_id: artifact.id, kind: ref.kind, url: ref.url, ref: ref.ref ?? null, title: ref.title ?? null, source, created_by: ctx.actorId })
      .onConflict((oc) => oc.columns(['artifact_id', 'kind', 'url']).where('deleted_at', 'is', null).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!row) return null;
    await this.audit.append(trx, {
      projectId: ctx.projectId,
      actorId: ctx.actorId,
      action: 'external_ref.created',
      entityType: 'external_ref',
      entityId: row.id,
      after: { artifactKey: artifact.key, kind: ref.kind, url: ref.url, ref: ref.ref ?? null, title: ref.title ?? null, source },
    });
    return row.id;
  }

  async create(ctx: ActorCtx, input: CreateExternalRefInput, viaToken: boolean): Promise<ExternalRefView> {
    const id = await this.db.transaction().execute(async (trx) => {
      const a = await trx.selectFrom('artifacts').select(['id', 'key']).where('project_id', '=', ctx.projectId).where('key', '=', input.artifactKey).where('deleted_at', 'is', null).executeTakeFirst();
      if (!a) throw notFound(`artifact ${input.artifactKey}`);
      const id = await this.add(trx, ctx, a, input, viaToken ? 'api' : 'manual');
      if (id) return id;
      const existing = await trx.selectFrom('external_refs').select('id').where('artifact_id', '=', a.id).where('kind', '=', input.kind).where('url', '=', input.url).where('deleted_at', 'is', null).executeTakeFirstOrThrow();
      return existing.id;
    });
    return this.view(await this.query().where('x.id', '=', id).executeTakeFirstOrThrow());
  }

  async remove(ctx: ActorCtx, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('external_refs').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
      if (!r) throw notFound(`external reference ${id}`);
      await trx.updateTable('external_refs').set({ deleted_at: new Date(), deleted_by: ctx.actorId }).where('id', '=', id).execute();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'external_ref.deleted', entityType: 'external_ref', entityId: id, before: { kind: r.kind, url: r.url }, reason });
    });
  }

  static isTokenUser(subject: string): boolean {
    return subject.startsWith(TOKEN_SUBJECT_PREFIX);
  }

  // ------------------------------------------------------------------ Git hook settings

  private gitView(projectKey: string, r: { secret: string; repo_url: string | null; updated_at: Date }): GitIntegrationView {
    return { repoUrl: r.repo_url, hookPath: `/api/v1/hooks/git/${projectKey}`, secret: r.secret, updatedAt: r.updated_at.toISOString() };
  }

  async git(ctx: ProjectContext): Promise<GitIntegrationView | null> {
    const r = await this.db.selectFrom('git_integrations').selectAll().where('project_id', '=', ctx.projectId).executeTakeFirst();
    return r ? this.gitView(ctx.projectKey, r) : null;
  }

  async setGit(ctx: ActorCtx, input: SetGitIntegrationInput): Promise<GitIntegrationView> {
    await this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('git_integrations').selectAll().where('project_id', '=', ctx.projectId).forUpdate().executeTakeFirst();
      const secret = !before || input.regenerateSecret ? randomBytes(24).toString('hex') : before.secret;
      const repoUrl = input.repoUrl ?? before?.repo_url ?? null;
      await trx
        .insertInto('git_integrations')
        .values({ project_id: ctx.projectId, secret, repo_url: repoUrl, updated_by: ctx.actorId })
        .onConflict((oc) => oc.column('project_id').doUpdateSet({ secret, repo_url: repoUrl, updated_by: ctx.actorId, updated_at: new Date() }))
        .execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'git_integration.set',
        entityType: 'git_integration',
        entityId: ctx.projectId,
        before: before ? { repoUrl: before.repo_url } : null,
        after: { repoUrl, secretRotated: !before || !!input.regenerateSecret },
      });
    });
    return (await this.git(ctx))!;
  }

  // ------------------------------------------------------------------ inbound hook

  /**
   * A push / pull-request webhook from GitHub, GitLab or anything that sends the
   * same shape. Authenticated by the project's shared secret: GitHub's HMAC header
   * X-Hub-Signature-256, or GitLab's X-Gitlab-Token.
   */
  async receive(projectKey: string, headers: Record<string, string | string[] | undefined>, rawBody: Buffer | undefined, body: unknown): Promise<GitPushResultView> {
    const p = await this.db.selectFrom('projects as p').innerJoin('git_integrations as g', 'g.project_id', 'p.id').select(['p.id', 'p.key', 'g.secret', 'g.repo_url']).where('p.key', '=', projectKey).where('p.deleted_at', 'is', null).executeTakeFirst();
    // Same answer for "no such project" and "bad signature": do not leak which projects exist.
    if (!p) throw unauthorized('unknown project or Git integration not set up');
    const h = (k: string) => {
      const v = headers[k];
      return Array.isArray(v) ? v[0] : v;
    };
    const sig = h('x-hub-signature-256');
    const gitlab = h('x-gitlab-token');
    let ok = false;
    if (sig && rawBody) {
      const expected = Buffer.from(`sha256=${createHmac('sha256', p.secret).update(rawBody).digest('hex')}`);
      const given = Buffer.from(sig);
      ok = expected.length === given.length && timingSafeEqual(expected, given);
    } else if (gitlab) {
      const a = Buffer.from(gitlab);
      const b = Buffer.from(p.secret);
      ok = a.length === b.length && timingSafeEqual(a, b);
    }
    if (!ok) throw unauthorized('unknown project or Git integration not set up');

    const event = h('x-github-event') ?? h('x-gitlab-event') ?? 'push';
    const payload = (body ?? {}) as Record<string, unknown>;
    const mentions: { kind: ExternalRefKind; url: string; ref: string | null; title: string | null; keys: string[] }[] = [];
    let commits = 0;
    if (event === 'ping') return { commits: 0, referenced: [], unknownKeys: [] };
    const repoUrl = ((payload.repository as Record<string, unknown> | undefined)?.html_url as string | undefined) ?? ((payload.project as Record<string, unknown> | undefined)?.web_url as string | undefined) ?? p.repo_url ?? null;
    if (Array.isArray(payload.commits)) {
      for (const c of payload.commits as Commit[]) {
        commits++;
        const url = c.url ?? (repoUrl && c.id ? `${repoUrl.replace(/\/$/, '')}/commit/${c.id}` : null);
        if (!url) continue;
        mentions.push({ kind: 'commit', url, ref: c.id ? c.id.slice(0, 40) : null, title: (c.message ?? '').split('\n')[0]!.slice(0, 500) || null, keys: keysInText(c.message) });
      }
    }
    const pr = (payload.pull_request ?? payload.merge_request ?? (payload.object_kind === 'merge_request' ? payload.object_attributes : undefined)) as Record<string, unknown> | undefined;
    if (pr) {
      const url = (pr.html_url ?? pr.url ?? pr.web_url) as string | undefined;
      const num = (pr.number ?? pr.iid) as number | undefined;
      const title = (pr.title as string | undefined) ?? '';
      if (url) mentions.push({ kind: 'pull_request', url, ref: num !== undefined ? `#${num}` : null, title: `${num !== undefined ? `#${num} ` : ''}${title}`.slice(0, 500), keys: keysInText(`${title}\n${(pr.body ?? pr.description ?? '') as string}\n${(pr.head as Record<string, unknown> | undefined)?.ref ?? pr.source_branch ?? ''}`) });
    }
    const allKeys = [...new Set(mentions.flatMap((m) => m.keys))];
    const live = allKeys.length
      ? await this.db.selectFrom('artifacts').select(['id', 'key']).where('project_id', '=', p.id).where('key', 'in', allKeys).where('deleted_at', 'is', null).orderBy(liveFirst).execute()
      : [];
    const byKey = new Map(live.map((a) => [a.key, a]));
    const system = await this.db.selectFrom('users').select('id').where('subject', '=', SYSTEM_SUBJECT).executeTakeFirstOrThrow();
    const ctx: ActorCtx = { projectId: p.id, projectKey: p.key, role: 'author', actorId: system.id };
    const referenced: GitPushResultView['referenced'] = [];
    await this.db.transaction().execute(async (trx) => {
      for (const m of mentions) {
        for (const k of m.keys) {
          const a = byKey.get(k);
          if (!a) continue;
          const id = await this.add(trx, ctx, a, m, 'git');
          if (id) referenced.push({ artifactKey: k, kind: m.kind, url: m.url });
        }
      }
    });
    return { commits, referenced, unknownKeys: allKeys.filter((k) => !byKey.has(k)) };
  }
}
