import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { sql } from 'kysely';
import { CreateLinkTypeSchema, DEFAULT_LINK_TYPES, type CreateLinkTypeInput, type LinkTypeView, type UpdateLinkTypeInput } from '@rm/domain';
import { DATABASE, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { conflict, notFound, preconditionFailed } from '../common/errors';

export const SYSTEM_SUBJECT = 'rm:system';

interface LinkTypeRow {
  id: string;
  key: string;
  name: string;
  reverse_name: string;
  description: string | null;
  suspect_on_source_change: boolean;
  suspect_on_target_change: boolean;
  retired: boolean;
  version_number: number;
}

export function linkTypeView(r: LinkTypeRow): LinkTypeView {
  return {
    id: r.id,
    key: r.key,
    name: r.name,
    reverseName: r.reverse_name,
    description: r.description,
    suspectOnSourceChange: r.suspect_on_source_change,
    suspectOnTargetChange: r.suspect_on_target_change,
    retired: r.retired,
    versionNumber: r.version_number,
  };
}

const snapshot = (r: LinkTypeRow) => {
  const v = linkTypeView(r);
  return { key: v.key, name: v.name, reverseName: v.reverseName, description: v.description, suspectOnSourceChange: v.suspectOnSourceChange, suspectOnTargetChange: v.suspectOnTargetChange, retired: v.retired };
};

@Injectable()
export class LinkTypesService implements OnApplicationBootstrap {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /**
   * Projects created before Phase 2 have no link types. Give them the defaults
   * once, as the system user, with audit entries.
   */
  async onApplicationBootstrap(): Promise<void> {
    const system = await this.db.selectFrom('users').select('id').where('subject', '=', SYSTEM_SUBJECT).executeTakeFirst();
    if (!system) return;
    const missing = await this.db
      .selectFrom('projects as p')
      .select('p.id')
      .where('p.deleted_at', 'is', null)
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom('link_types as t').select('t.id').whereRef('t.project_id', '=', 'p.id'))))
      .execute();
    for (const p of missing) {
      await this.db.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${p.id}::text, 77))`.execute(trx);
        const has = await trx.selectFrom('link_types').select('id').where('project_id', '=', p.id).executeTakeFirst();
        if (has) return;
        for (const t of DEFAULT_LINK_TYPES) await this.create(trx, p.id, system.id, t, 'default link types added by the Phase 2 upgrade');
      });
    }
  }

  async list(projectId: string, trx?: Tx): Promise<LinkTypeView[]> {
    const rows = await (trx ?? this.db).selectFrom('link_types').selectAll().where('project_id', '=', projectId).orderBy('created_at').orderBy('key').execute();
    return rows.map(linkTypeView);
  }

  async getByKey(projectId: string, key: string, trx?: Tx): Promise<LinkTypeView> {
    const r = await (trx ?? this.db).selectFrom('link_types').selectAll().where('project_id', '=', projectId).where('key', '=', key).executeTakeFirst();
    if (!r) throw notFound(`link type ${key}`);
    return linkTypeView(r);
  }

  async create(trx: Tx, projectId: string, actorId: string, raw: CreateLinkTypeInput, reason?: string): Promise<LinkTypeView> {
    const input = CreateLinkTypeSchema.parse(raw);
    const exists = await trx.selectFrom('link_types').select('id').where('project_id', '=', projectId).where('key', '=', input.key).executeTakeFirst();
    if (exists) throw conflict(`link type ${input.key} already exists`);
    const r = await trx
      .insertInto('link_types')
      .values({
        project_id: projectId,
        key: input.key,
        name: input.name,
        reverse_name: input.reverseName,
        description: input.description ?? null,
        suspect_on_source_change: input.suspectOnSourceChange,
        suspect_on_target_change: input.suspectOnTargetChange,
        created_by: actorId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.audit.append(trx, {
      projectId,
      actorId,
      action: 'link_type.created',
      entityType: 'link_type',
      entityId: input.key,
      after: snapshot(r),
      reason,
    });
    return linkTypeView(r);
  }

  async update(projectId: string, actorId: string, key: string, expected: number, input: UpdateLinkTypeInput): Promise<LinkTypeView> {
    return this.db.transaction().execute(async (trx) => {
      const cur = await trx.selectFrom('link_types').selectAll().where('project_id', '=', projectId).where('key', '=', key).forUpdate().executeTakeFirst();
      if (!cur) throw notFound(`link type ${key}`);
      if (cur.version_number !== expected) throw preconditionFailed(`link type ${key} is at version ${cur.version_number}`, { currentVersion: cur.version_number });
      const next = {
        name: input.name ?? cur.name,
        reverse_name: input.reverseName ?? cur.reverse_name,
        description: input.description === undefined ? cur.description : input.description,
        suspect_on_source_change: input.suspectOnSourceChange ?? cur.suspect_on_source_change,
        suspect_on_target_change: input.suspectOnTargetChange ?? cur.suspect_on_target_change,
        retired: input.retired ?? cur.retired,
      };
      const r = await trx
        .updateTable('link_types')
        .set({ ...next, version_number: cur.version_number + 1, updated_at: new Date() })
        .where('id', '=', cur.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId,
        actorId,
        action: 'link_type.updated',
        entityType: 'link_type',
        entityId: key,
        before: snapshot(cur),
        after: snapshot(r),
        reason: input.reason,
      });
      return linkTypeView(r);
    });
  }
}
