import { Inject, Injectable } from '@nestjs/common';
import { roleAllows, type Permission, type Role } from '@rm/domain';
import { DATABASE, type Database, type Tx } from '../db/database';
import { forbidden, notFound } from '../common/errors';
import type { CurrentUser } from '../auth/auth.guard';

export interface ProjectContext {
  projectId: string;
  projectKey: string;
  role: Role;
}

/** Project-level RBAC. Non-members get 404 so project existence does not leak. */
@Injectable()
export class AccessService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async require(projectKey: string, user: CurrentUser, permission: Permission, trx?: Tx): Promise<ProjectContext> {
    const row = await (trx ?? this.db)
      .selectFrom('projects as p')
      .leftJoin('project_members as m', (j) => j.onRef('m.project_id', '=', 'p.id').on('m.user_id', '=', user.id))
      .select(['p.id', 'p.key', 'm.role'])
      .where('p.key', '=', projectKey)
      .where('p.deleted_at', 'is', null)
      .executeTakeFirst();
    if (!row || !row.role) throw notFound(`project ${projectKey}`);
    const role = row.role as Role;
    if (!roleAllows(role, permission)) throw forbidden(`role ${role} cannot ${permission}`);
    return { projectId: row.id, projectKey: row.key, role };
  }
}
