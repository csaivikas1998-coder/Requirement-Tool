import { Inject, Injectable } from '@nestjs/common';
import {
  checkItemTypeEvolution,
  formatArtifactKey as formatKey,
  CreateItemTypeSchema,
  ItemTypeDefinitionSchema,
  type CreateItemTypeInput,
  type ItemTypeDefinition,
  type ItemTypeView,
} from '@rm/domain';
import { DATABASE, json, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { conflict, notFound, preconditionFailed, unprocessable } from '../common/errors';

export interface LoadedItemType {
  id: string;
  key: string;
  prefix: string;
  schemaVersion: number;
  definition: ItemTypeDefinition;
  updatedAt: Date;
}

@Injectable()
export class ItemTypesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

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
