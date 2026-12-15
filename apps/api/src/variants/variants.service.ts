import { Inject, Injectable } from '@nestjs/common';
import {
  applies,
  checkSelection,
  completeSelection,
  type CreateFeatureInput,
  type CreateVariantInput,
  type DocumentRowView,
  type DocumentTreeView,
  type FeatureKind,
  type FeatureNode,
  type FeatureView,
  type UpdateFeatureInput,
  type UpdateVariantInput,
  type VariantView,
} from '@rm/domain';
import { DATABASE, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { DocumentsService } from '../documents/documents.service';
import { badRequest, conflict, notFound, preconditionFailed, unprocessable } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

interface FeatureRow {
  id: string;
  key: string;
  name: string;
  description: string | null;
  parent_id: string | null;
  kind: string;
  retired: boolean;
  version_number: number;
}

/**
 * Feature model and variants. A variant's selection is stored as given plus what
 * it implies (ancestors, mandatory children), and is re-checked against the model
 * whenever it is read, since the model can grow later.
 */
@Injectable()
export class VariantsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
  ) {}

  // ------------------------------------------------------------------ feature model

  private async rows(projectId: string, trx?: Tx): Promise<FeatureRow[]> {
    return (trx ?? this.db).selectFrom('features').select(['id', 'key', 'name', 'description', 'parent_id', 'kind', 'retired', 'version_number']).where('project_id', '=', projectId).orderBy('key').execute();
  }

  private toViews(rows: FeatureRow[]): FeatureView[] {
    const keyOf = new Map(rows.map((r) => [r.id, r.key]));
    return rows.map((r) => ({ key: r.key, name: r.name, description: r.description, parentKey: r.parent_id ? keyOf.get(r.parent_id)! : null, kind: r.kind as FeatureKind, retired: r.retired, versionNumber: r.version_number }));
  }

  async model(projectId: string, trx?: Tx): Promise<FeatureNode[]> {
    return this.toViews(await this.rows(projectId, trx)).map((f) => ({ key: f.key, parentKey: f.parentKey, kind: f.kind, retired: f.retired }));
  }

  async features(ctx: ProjectContext): Promise<FeatureView[]> {
    return this.toViews(await this.rows(ctx.projectId));
  }

  async createFeature(ctx: ActorCtx, input: CreateFeatureInput & { kind: FeatureKind }): Promise<FeatureView> {
    await this.db.transaction().execute(async (trx) => {
      const rows = await this.rows(ctx.projectId, trx);
      if (rows.some((r) => r.key.toLowerCase() === input.key.toLowerCase())) throw conflict(`feature ${input.key} already exists`);
      const parent = input.parentKey ? rows.find((r) => r.key === input.parentKey) : null;
      if (input.parentKey && !parent) throw notFound(`feature ${input.parentKey}`);
      const f = await trx
        .insertInto('features')
        .values({ project_id: ctx.projectId, key: input.key, name: input.name, description: input.description ?? null, parent_id: parent?.id ?? null, kind: input.kind, created_by: ctx.actorId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'feature.created', entityType: 'feature', entityId: f.id, after: { key: input.key, name: input.name, parent: input.parentKey ?? null, kind: input.kind } });
    });
    return (await this.features(ctx)).find((f) => f.key === input.key)!;
  }

  async updateFeature(ctx: ActorCtx, key: string, expected: number, input: UpdateFeatureInput): Promise<FeatureView> {
    await this.db.transaction().execute(async (trx) => {
      const rows = await this.rows(ctx.projectId, trx);
      const f = rows.find((r) => r.key === key);
      if (!f) throw notFound(`feature ${key}`);
      await trx.selectFrom('features').select('id').where('id', '=', f.id).forUpdate().execute();
      if (f.version_number !== expected) throw preconditionFailed(`feature ${key} changed (now version ${f.version_number})`, { currentVersion: f.version_number });
      let parentId = f.parent_id;
      if (input.parentKey !== undefined) {
        const p = input.parentKey === null ? null : rows.find((r) => r.key === input.parentKey);
        if (input.parentKey !== null && !p) throw notFound(`feature ${input.parentKey}`);
        for (let cur = p ?? null; cur; cur = rows.find((r) => r.id === cur!.parent_id) ?? null) {
          if (cur.id === f.id) throw badRequest('a feature cannot be moved under itself or its descendants');
        }
        parentId = p?.id ?? null;
      }
      const next = {
        name: input.name ?? f.name,
        description: input.description === undefined ? f.description : input.description,
        parent_id: parentId,
        kind: input.kind ?? f.kind,
        retired: input.retired ?? f.retired,
      };
      await trx.updateTable('features').set({ ...next, version_number: f.version_number + 1, updated_at: new Date() }).where('id', '=', f.id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'feature.updated',
        entityType: 'feature',
        entityId: f.id,
        before: { key, name: f.name, parentId: f.parent_id, kind: f.kind, retired: f.retired },
        after: { key, ...next },
      });
    });
    return (await this.features(ctx)).find((f) => f.key === key)!;
  }

  // ------------------------------------------------------------------ variants

  private async variantView(model: FeatureNode[], r: { id: string; name: string; description: string | null; features: string[]; version_number: number; created_at: Date; updated_at: Date }): Promise<VariantView> {
    const sel = completeSelection(model, r.features);
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      features: sel,
      versionNumber: r.version_number,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      problems: checkSelection(model, new Set(sel)),
    };
  }

  async list(ctx: ProjectContext): Promise<VariantView[]> {
    const model = await this.model(ctx.projectId);
    const rows = await this.db.selectFrom('variants').selectAll().where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).orderBy('name').execute();
    return Promise.all(rows.map((r) => this.variantView(model, r)));
  }

  async get(ctx: ProjectContext, id: string, trx?: Tx): Promise<VariantView> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound(`variant ${id}`);
    const r = await (trx ?? this.db).selectFrom('variants').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!r) throw notFound(`variant ${id}`);
    return this.variantView(await this.model(ctx.projectId, trx), r);
  }

  private async validated(trx: Tx, projectId: string, features: string[]): Promise<string[]> {
    const model = await this.model(projectId, trx);
    const sel = completeSelection(model, features);
    const problems = checkSelection(model, new Set(sel));
    if (problems.length) throw unprocessable(`not a valid variant: ${problems.join('; ')}`, problems);
    return sel;
  }

  async create(ctx: ActorCtx, input: CreateVariantInput): Promise<VariantView> {
    const id = await this.db.transaction().execute(async (trx) => {
      const sel = await this.validated(trx, ctx.projectId, input.features);
      const v = await trx.insertInto('variants').values({ project_id: ctx.projectId, name: input.name, description: input.description ?? null, features: sel, created_by: ctx.actorId }).returning('id').executeTakeFirstOrThrow();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'variant.created', entityType: 'variant', entityId: v.id, after: { name: input.name, features: sel } });
      return v.id;
    });
    return this.get(ctx, id);
  }

  async update(ctx: ActorCtx, id: string, expected: number, input: UpdateVariantInput): Promise<VariantView> {
    await this.db.transaction().execute(async (trx) => {
      const v = await trx.selectFrom('variants').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
      if (!v) throw notFound(`variant ${id}`);
      if (v.version_number !== expected) throw preconditionFailed(`variant changed (now version ${v.version_number})`, { currentVersion: v.version_number });
      const features = input.features ? await this.validated(trx, ctx.projectId, input.features) : v.features;
      const next = { name: input.name ?? v.name, description: input.description === undefined ? v.description : input.description, features };
      await trx.updateTable('variants').set({ ...next, version_number: v.version_number + 1, updated_at: new Date() }).where('id', '=', id).execute();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'variant.updated', entityType: 'variant', entityId: id, before: { name: v.name, features: v.features }, after: next });
    });
    return this.get(ctx, id);
  }

  async remove(ctx: ActorCtx, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const v = await trx.selectFrom('variants').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
      if (!v) throw notFound(`variant ${id}`);
      await trx.updateTable('variants').set({ deleted_at: new Date(), deleted_by: ctx.actorId }).where('id', '=', id).execute();
      await this.audit.append(trx, { projectId: ctx.projectId, actorId: ctx.actorId, action: 'variant.deleted', entityType: 'variant', entityId: id, before: { name: v.name, features: v.features }, reason });
    });
  }

  // ------------------------------------------------------------------ variant views of documents

  /**
   * Keep rows whose applicability holds for the selection and whose parent is
   * kept (excluding a heading excludes its section). Outline numbers are redone.
   */
  static filterRows(rows: DocumentRowView[], selected: ReadonlySet<string>): DocumentRowView[] {
    const kept = new Set<string>();
    const out: DocumentRowView[] = [];
    const counters = new Map<string | null, number>();
    const outline = new Map<string, string>();
    for (const r of rows) {
      if (r.parentNodeId && !kept.has(r.parentNodeId)) continue;
      if (!applies(r.artifact.applicability, selected)) continue;
      kept.add(r.nodeId);
      const n = (counters.get(r.parentNodeId) ?? 0) + 1;
      counters.set(r.parentNodeId, n);
      const o = r.parentNodeId ? `${outline.get(r.parentNodeId)}.${n}` : `${n}`;
      outline.set(r.nodeId, o);
      out.push({ ...r, outline: o });
    }
    return out;
  }

  async filteredTree(ctx: ProjectContext, documentId: string, variantId: string): Promise<DocumentTreeView & { variant: VariantView; excluded: number }> {
    const variant = await this.get(ctx, variantId);
    const tree = await this.documents.tree(ctx, documentId);
    const rows = VariantsService.filterRows(tree.rows, new Set(variant.features));
    return { ...tree, rows, variant, excluded: tree.rows.length - rows.length };
  }
}
