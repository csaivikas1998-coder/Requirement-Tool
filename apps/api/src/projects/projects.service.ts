import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_ITEM_TYPES, DEFAULT_LINK_TYPES, permissionsFor, type CreateProjectInput, type MemberView, type ProjectView, type Role } from '@rm/domain';
import { DATABASE, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { ItemTypesService } from '../item-types/item-types.service';
import { LinkTypesService } from '../links/link-types.service';
import { conflict, notFound, preconditionFailed } from '../common/errors';
import type { CurrentUser } from '../auth/auth.guard';

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly itemTypes: ItemTypesService,
    private readonly linkTypes: LinkTypesService,
  ) {}

  /** Any signed-in user may create a project and becomes its first admin. */
  async create(user: CurrentUser, input: CreateProjectInput): Promise<ProjectView> {
    const projectId = await this.db.transaction().execute(async (trx) => {
      const existing = await trx.selectFrom('projects').select('id').where('key', '=', input.key).executeTakeFirst();
      if (existing) throw conflict(`project key ${input.key} is taken (keys are never reused)`);
      const p = await trx
        .insertInto('projects')
        .values({ key: input.key, name: input.name, description: input.description ?? null, created_by: user.id })
        .returning(['id'])
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId: p.id,
        actorId: user.id,
        action: 'project.created',
        entityType: 'project',
        entityId: input.key,
        after: { key: input.key, name: input.name, description: input.description ?? null },
      });
      await trx.insertInto('project_members').values({ project_id: p.id, user_id: user.id, role: 'admin', granted_by: user.id }).execute();
      await this.audit.append(trx, {
        projectId: p.id,
        actorId: user.id,
        action: 'member.set',
        entityType: 'member',
        entityId: user.id,
        after: { userId: user.id, username: user.username, role: 'admin' },
        reason: 'project creator',
      });
      for (const t of DEFAULT_ITEM_TYPES) await this.itemTypes.create(trx, p.id, user.id, t);
      for (const t of DEFAULT_LINK_TYPES) await this.linkTypes.create(trx, p.id, user.id, t);
      return p.id;
    });
    return this.getById(projectId, user);
  }

  async listForUser(user: CurrentUser): Promise<ProjectView[]> {
    const rows = await this.db
      .selectFrom('projects as p')
      .innerJoin('project_members as m', (j) => j.onRef('m.project_id', '=', 'p.id').on('m.user_id', '=', user.id))
      .selectAll('p')
      .select('m.role')
      .where('p.deleted_at', 'is', null)
      .orderBy('p.key')
      .execute();
    return rows.map((r) => this.view(r, r.role as Role));
  }

  async getById(projectId: string, user: CurrentUser): Promise<ProjectView> {
    const r = await this.db
      .selectFrom('projects as p')
      .leftJoin('project_members as m', (j) => j.onRef('m.project_id', '=', 'p.id').on('m.user_id', '=', user.id))
      .selectAll('p')
      .select('m.role')
      .where('p.id', '=', projectId)
      .executeTakeFirstOrThrow();
    return this.view(r, (r.role as Role | null) ?? null);
  }

  async update(projectId: string, user: CurrentUser, expected: number, input: { name?: string; description?: string | null }): Promise<ProjectView> {
    await this.db.transaction().execute(async (trx) => {
      const cur = await trx.selectFrom('projects').selectAll().where('id', '=', projectId).forUpdate().executeTakeFirstOrThrow();
      if (cur.version_number !== expected) throw preconditionFailed(`project is at version ${cur.version_number}`, { currentVersion: cur.version_number });
      const next = { name: input.name ?? cur.name, description: input.description === undefined ? cur.description : input.description };
      await trx.updateTable('projects').set({ ...next, version_number: cur.version_number + 1, updated_at: new Date() }).where('id', '=', projectId).execute();
      await this.audit.append(trx, {
        projectId,
        actorId: user.id,
        action: 'project.updated',
        entityType: 'project',
        entityId: cur.key,
        before: { name: cur.name, description: cur.description },
        after: next,
      });
    });
    return this.getById(projectId, user);
  }

  async members(projectId: string): Promise<MemberView[]> {
    const rows = await this.db
      .selectFrom('project_members as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .select(['u.id', 'u.username', 'u.display_name', 'u.email', 'm.role', 'm.granted_at'])
      .where('m.project_id', '=', projectId)
      // API tokens act as service users; they are listed under Integrations instead.
      .where('u.subject', 'not like', 'rm:token:%')
      .orderBy('u.username')
      .execute();
    return rows.map((r) => ({
      user: { id: r.id, username: r.username, displayName: r.display_name, email: r.email },
      role: r.role as Role,
      grantedAt: r.granted_at.toISOString(),
    }));
  }

  /** Grant or change a role. The user must have signed in at least once. */
  async setMember(projectId: string, actor: CurrentUser, username: string, role: Role, reason?: string): Promise<MemberView[]> {
    await this.db.transaction().execute(async (trx) => {
      const target = await trx.selectFrom('users').select(['id', 'username']).where('username', '=', username).executeTakeFirst();
      if (!target) throw notFound(`user ${username} (they need to sign in once first)`);
      const cur = await trx.selectFrom('project_members').selectAll().where('project_id', '=', projectId).where('user_id', '=', target.id).forUpdate().executeTakeFirst();
      if (cur?.role === role) return;
      if (cur?.role === 'admin' && role !== 'admin') await this.assertNotLastAdmin(trx, projectId);
      await trx
        .insertInto('project_members')
        .values({ project_id: projectId, user_id: target.id, role, granted_by: actor.id })
        .onConflict((oc) => oc.columns(['project_id', 'user_id']).doUpdateSet({ role, granted_by: actor.id, granted_at: new Date() }))
        .execute();
      await this.audit.append(trx, {
        projectId,
        actorId: actor.id,
        action: 'member.set',
        entityType: 'member',
        entityId: target.id,
        before: cur ? { userId: target.id, username: target.username, role: cur.role } : null,
        after: { userId: target.id, username: target.username, role },
        reason,
      });
    });
    return this.members(projectId);
  }

  async removeMember(projectId: string, actor: CurrentUser, username: string, reason?: string): Promise<MemberView[]> {
    await this.db.transaction().execute(async (trx) => {
      const target = await trx.selectFrom('users').select(['id', 'username']).where('username', '=', username).executeTakeFirst();
      const cur = target
        ? await trx.selectFrom('project_members').selectAll().where('project_id', '=', projectId).where('user_id', '=', target.id).forUpdate().executeTakeFirst()
        : undefined;
      if (!target || !cur) throw notFound(`member ${username}`);
      if (cur.role === 'admin') await this.assertNotLastAdmin(trx, projectId);
      await trx.deleteFrom('project_members').where('project_id', '=', projectId).where('user_id', '=', target.id).execute();
      await this.audit.append(trx, {
        projectId,
        actorId: actor.id,
        action: 'member.removed',
        entityType: 'member',
        entityId: target.id,
        before: { userId: target.id, username: target.username, role: cur.role },
        after: null,
        reason,
      });
    });
    return this.members(projectId);
  }

  private async assertNotLastAdmin(trx: Tx, projectId: string): Promise<void> {
    const admins = await trx
      .selectFrom('project_members')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('project_id', '=', projectId)
      .where('role', '=', 'admin')
      .executeTakeFirstOrThrow();
    if (Number(admins.n) <= 1) throw conflict('a project must keep at least one admin');
  }

  private view(
    r: { id: string; key: string; name: string; description: string | null; created_at: Date; version_number: number; published_at: Date | null },
    role: Role | null,
  ): ProjectView {
    return {
      id: r.id,
      key: r.key,
      name: r.name,
      description: r.description,
      createdAt: r.created_at.toISOString(),
      versionNumber: r.version_number,
      publishedAt: r.published_at ? r.published_at.toISOString() : null,
      myRole: role,
      myPermissions: permissionsFor(role),
    };
  }
}
