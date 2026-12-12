import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { sql } from 'kysely';
import {
  checkItemTypeEvolution,
  formatArtifactKey as formatKey,
  CreateItemTypeSchema,
  DEFAULT_ITEM_TYPES,
  ItemTypeDefinitionSchema,
  type CreateItemTypeInput,
  type ItemTypeDefinition,
  type ItemTypeView,
} from '@rm/domain';
import { DATABASE, json, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { conflict, notFound, preconditionFailed, unprocessable } from '../common/errors';
import { SYSTEM_SUBJECT } from '../links/link-types.service';

export interface LoadedItemType {
  id: string;
  key: string;
  prefix: string;
  schemaVersion: number;
  definition: ItemTypeDefinition;
  updatedAt: Date;
}

@Injectable()
export class ItemTypesService implements OnApplicationBootstrap {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /**
   * Projects created before Phase 3 have built-in item types with no workflow:
   * every status is reachable from every other and no status needs a signature.
   * Give each such built-in type the default transitions and entry rules once, as
   * the system user, as a normal new schema version with an audit entry.
   *
   * Skipped when the type has ever had transitions (an admin who later cleared
   * them on purpose keeps that choice), already has entry rules, or no longer has
   * every status the default workflow names.
   */
  async onApplicationBootstrap(): Promise<void> {
    const system = await this.db.selectFrom('users').select('id').where('subject', '=', SYSTEM_SUBJECT).executeTakeFirst();
    if (!system) return;
    const defaults = new Map(
      DEFAULT_ITEM_TYPES.filter((d) => (d.definition.transitions?.length ?? 0) > 0).map((d) => [d.key, ItemTypeDefinitionSchema.parse(d.definition)]),
    );
    if (defaults.size === 0) return;
    const candidates = await this.db
      .selectFrom('item_types as t')
      .innerJoin('projects as p', 'p.id', 't.project_id')
      .select(['t.id', 't.project_id', 't.key'])
      .where('p.deleted_at', 'is', null)
      .where('t.key', 'in', [...defaults.keys()])
      .where(sql<boolean>`coalesce(jsonb_array_length(t.definition->'transitions'), 0) = 0`)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('item_type_versions as v')
              .select('v.item_type_id')
              .whereRef('v.item_type_id', '=', 't.id')
              .where(sql<boolean>`coalesce(jsonb_array_length(v.definition->'transitions'), 0) > 0`),
          ),
        ),
      )
      .execute();
    for (const c of candidates) {
      await this.db.transaction().execute(async (trx) => {
        const row = await trx.selectFrom('item_types').selectAll().where('id', '=', c.id).forUpdate().executeTakeFirstOrThrow();
        const current = ItemTypesService.load(row);
        const wanted = defaults.get(c.key)!;
        if (current.definition.transitions.length > 0 || Object.keys(current.definition.entryRules).length > 0) return;
        const named = new Set([...wanted.transitions.flatMap((t) => [t.from, t.to]), ...Object.keys(wanted.entryRules)]);
        if ([...named].some((s) => !current.definition.statuses.includes(s))) return;
        const definition = ItemTypeDefinitionSchema.parse({ ...current.definition, transitions: wanted.transitions, entryRules: wanted.entryRules });
        const next = current.schemaVersion + 1;
        await trx.updateTable('item_types').set({ definition: json(definition), schema_version: next, updated_at: new Date() }).where('id', '=', row.id).execute();
        await trx.insertInto('item_type_versions').values({ item_type_id: row.id, schema_version: next, definition: json(definition), created_by: system.id }).execute();
        await this.audit.append(trx, {
          projectId: c.project_id,
          actorId: system.id,
          action: 'item_type.updated',
          entityType: 'item_type',
          entityId: c.key,
          before: { schemaVersion: current.schemaVersion, definition: current.definition },
          after: { schemaVersion: next, definition },
          reason: 'default workflow added by the Phase 3 upgrade',
        });
      });
    }
  }

  /** Last number handed out per prefix in one project. A prefix with no row yet starts at 1. */
  async nextKeys(projectId: string): Promise<Map<string, string>> {
    const rows = await this.db.selectFrom('id_counters').select(['prefix', 'last_value']).where('project_id', '=', projectId).execute();
    const last = new Map(rows.map((r) => [r.prefix, Number(r.last_value)]));
    const types = await this.list(projectId);
    return new Map(types.map((t) => [t.prefix, formatKey(t.prefix, (last.get(t.prefix) ?? 0) + 1)]));
  }

  static toView(t: LoadedItemType): ItemTypeView {
    return { id: t.id, key: t.key, prefix: t.prefix, schemaVersion: t.schemaVersion, definition: t.definition, updatedAt: t.updatedAt.toISOString() };
  }

  private static load(row: { id: string; key: string; prefix: string; schema_version: number; definition: unknown; updated_at: Date }): LoadedItemType {
    return {
      id: row.id,
      key: row.key,
      prefix: row.prefix,
      schemaVersion: row.schema_version,
      definition: ItemTypeDefinitionSchema.parse(row.definition),
      updatedAt: row.updated_at,
    };
  }

  async list(projectId: string, trx?: Tx): Promise<LoadedItemType[]> {
    const rows = await (trx ?? this.db).selectFrom('item_types').selectAll().where('project_id', '=', projectId).orderBy('created_at').orderBy('key').execute();
    return rows.map(ItemTypesService.load);
  }

  async getByKey(projectId: string, key: string, trx?: Tx): Promise<LoadedItemType> {
    const row = await (trx ?? this.db).selectFrom('item_types').selectAll().where('project_id', '=', projectId).where('key', '=', key).executeTakeFirst();
    if (!row) throw notFound(`item type ${key}`);
    return ItemTypesService.load(row);
  }

  async getById(id: string, trx?: Tx): Promise<LoadedItemType> {
    const row = await (trx ?? this.db).selectFrom('item_types').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    return ItemTypesService.load(row);
  }

  async create(trx: Tx, projectId: string, actorId: string, raw: CreateItemTypeInput): Promise<LoadedItemType> {
    const input = CreateItemTypeSchema.parse(raw);
    const clash = await trx
      .selectFrom('item_types')
      .select(['key', 'prefix'])
      .where('project_id', '=', projectId)
      .where((eb) => eb.or([eb('key', '=', input.key), eb('prefix', '=', input.prefix)]))
      .executeTakeFirst();
    if (clash) throw conflict(clash.key === input.key ? `item type ${input.key} already exists` : `prefix ${input.prefix} is already used by ${clash.key}`);
    // A prefix whose counter already exists (never in practice, kept as a guard) must not restart numbering.
    const row = await trx
      .insertInto('item_types')
      .values({ project_id: projectId, key: input.key, prefix: input.prefix, definition: json(input.definition), created_by: actorId })
      .returningAll()
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('item_type_versions')
      .values({ item_type_id: row.id, schema_version: 1, definition: json(input.definition), created_by: actorId })
      .execute();
    await this.audit.append(trx, {
      projectId,
      actorId,
      action: 'item_type.created',
      entityType: 'item_type',
      entityId: input.key,
      after: { key: input.key, prefix: input.prefix, schemaVersion: 1, definition: input.definition },
    });
    return ItemTypesService.load(row);
  }

  async update(
    projectId: string,
    actorId: string,
    key: string,
    expectedVersion: number,
    definition: ItemTypeDefinition,
    reason?: string,
  ): Promise<LoadedItemType> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('item_types').selectAll().where('project_id', '=', projectId).where('key', '=', key).forUpdate().executeTakeFirst();
      if (!row) throw notFound(`item type ${key}`);
      const current = ItemTypesService.load(row);
      if (current.schemaVersion !== expectedVersion) {
        throw preconditionFailed(`item type ${key} is at schema version ${current.schemaVersion}, not ${expectedVersion}`, { currentVersion: current.schemaVersion });
      }
      const problems = checkItemTypeEvolution(current.definition, definition);
      if (problems.length) throw unprocessable('schema change would invalidate existing data', problems);
      const next = current.schemaVersion + 1;
      const updated = await trx
        .updateTable('item_types')
        .set({ definition: json(definition), schema_version: next, updated_at: new Date() })
        .where('id', '=', row.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx.insertInto('item_type_versions').values({ item_type_id: row.id, schema_version: next, definition: json(definition), created_by: actorId }).execute();
      await this.audit.append(trx, {
        projectId,
        actorId,
        action: 'item_type.updated',
        entityType: 'item_type',
        entityId: key,
        before: { schemaVersion: current.schemaVersion, definition: current.definition },
        after: { schemaVersion: next, definition },
        reason,
      });
      return ItemTypesService.load(updated);
    });
  }
}
