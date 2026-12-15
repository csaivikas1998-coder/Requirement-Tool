import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  formatArtifactKey as formatKey,
  featuresIn,
  parseApplicability,
  canonicalJson,
  checkTransition,
  EMPTY_DOC,
  richTextToPlain,
  roleAllows,
  semanticAttributeKeys,
  validateAttributes,
  type ArtifactVersionView,
  type ArtifactView,
  type CreateArtifactInput,
  type Priority,
  type RichTextDoc,
  type UpdateArtifactInput,
  type BatchUpdateArtifactsInput,
} from '@rm/domain';
import { DATABASE, json, type Database, type Tx, liveFirst } from '../db/database';
import type { ArtifactVersionRow } from '../db/schema';
import { AuditService } from '../audit/audit.service';
import { ItemTypesService, type LoadedItemType } from '../item-types/item-types.service';
import { LinksService } from '../links/links.service';
import { SignaturesService } from '../signatures/signatures.service';
import { conflict, forbidden, notFound, preconditionFailed, unprocessable } from '../common/errors';
import { artifactContentHash } from '../common/hash';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

type VersionWithUser = ArtifactVersionRow & { username: string; display_name: string | null; email: string | null };

export interface ArtifactListFilter {
  itemType?: string;
  status?: string;
  q?: string;
  includeDeleted?: boolean;
  limit: number;
  offset: number;
}

/** Fields that make up one version, before hashing. */
interface VersionFields {
  title: string;
  content: RichTextDoc;
  status: string;
  priority: Priority | null;
  attributes: Record<string, unknown>;
  applicability: string | null;
}

/** Summary written to the audit log (bodies live in artifact_versions). */
function auditSummary(versionNumber: number, f: VersionFields, hash: string): Record<string, unknown> {
  return { versionNumber, title: f.title, status: f.status, priority: f.priority, attributes: f.attributes, applicability: f.applicability, contentHash: hash };
}

@Injectable()
export class ArtifactsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly itemTypes: ItemTypesService,
    private readonly links: LinksService,
    private readonly signatures: SignaturesService,
  ) {}

  // ------------------------------------------------------------------ reads

  private versionQuery(trx?: Tx) {
    return (trx ?? this.db)
      .selectFrom('artifact_versions as v')
      .innerJoin('users as u', 'u.id', 'v.created_by')
      .selectAll('v')
      .select(['u.username', 'u.display_name', 'u.email']);
  }

  private versionView(a: { id: string; key: string }, itemTypeKey: string, v: VersionWithUser): ArtifactVersionView {
    return {
      id: v.id,
      artifactId: a.id,
      key: a.key,
      versionNumber: v.version_number,
      itemType: itemTypeKey,
      itemTypeSchemaVersion: v.item_type_schema_version,
      title: v.title,
      content: v.content as RichTextDoc,
      contentText: v.content_text,
      status: v.status,
      priority: v.priority as Priority | null,
      attributes: v.custom_attributes,
      contentHash: v.content_hash.trim(),
      changeReason: v.change_reason,
      applicability: v.applicability ?? null,
      createdAt: v.created_at.toISOString(),
      createdBy: { id: v.created_by, username: v.username, displayName: v.display_name, email: v.email },
    };
  }

  /** Current state of many artifacts, by id. Used by lists and document trees. */
  async viewsByIds(ctx: ProjectContext, ids: string[], trx?: Tx): Promise<Map<string, ArtifactView>> {
    const out = new Map<string, ArtifactView>();
    if (ids.length === 0) return out;
    const rows = await (trx ?? this.db)
      .selectFrom('artifacts as a')
      .innerJoin('artifact_versions as v', 'v.id', 'a.current_version_id')
      .innerJoin('users as u', 'u.id', 'v.created_by')
      .innerJoin('item_types as t', 't.id', 'a.item_type_id')
      .selectAll('v')
      .select(['u.username', 'u.display_name', 'u.email', 'a.key', 'a.created_at as a_created_at', 'a.deleted_at', 't.key as type_key', 't.definition as type_def'])
      .where('a.id', 'in', ids)
      .execute();
    for (const r of rows) {
      const def = r.type_def as { lockedStatuses?: string[] };
      const base = this.versionView({ id: r.artifact_id, key: r.key }, r.type_key, r);
      out.set(r.artifact_id, {
        ...base,
        uri: `/api/v1/projects/${ctx.projectKey}/artifacts/${r.key}`,
        locked: (def.lockedStatuses ?? []).includes(r.status),
        createdAtFirst: r.a_created_at.toISOString(),
        deletedAt: r.deleted_at ? r.deleted_at.toISOString() : null,
      });
    }
    return out;
  }

  async get(ctx: ProjectContext, key: string, trx?: Tx): Promise<ArtifactView> {
    const a = await (trx ?? this.db).selectFrom('artifacts').select(['id']).where('project_id', '=', ctx.projectId).where('key', '=', key).orderBy(liveFirst).orderBy('deleted_at', 'desc').executeTakeFirst();
    if (!a) throw notFound(`artifact ${key}`);
    const view = (await this.viewsByIds(ctx, [a.id], trx)).get(a.id)!;
    const docs = await (trx ?? this.db)
      .selectFrom('document_nodes as n')
      .innerJoin('documents as d', 'd.id', 'n.document_id')
      .select(['d.id', 'd.title'])
      .where('n.artifact_id', '=', a.id)
      .where('n.removed_at', 'is', null)
      .where('d.deleted_at', 'is', null)
      .orderBy('d.title')
      .execute();
    return { ...view, documents: docs };
  }

  async list(ctx: ProjectContext, f: ArtifactListFilter): Promise<{ items: ArtifactView[]; total: number }> {
    let q = this.db
      .selectFrom('artifacts as a')
      .innerJoin('artifact_versions as v', 'v.id', 'a.current_version_id')
      .innerJoin('item_types as t', 't.id', 'a.item_type_id')
      .where('a.project_id', '=', ctx.projectId);
    if (!f.includeDeleted) q = q.where('a.deleted_at', 'is', null);
    if (f.itemType) q = q.where('t.key', '=', f.itemType);
    if (f.status) q = q.where('v.status', '=', f.status);
    if (f.q) {
      const term = f.q.trim();
      q = q.where((eb) =>
        eb.or([
          eb('a.key', 'ilike', `%${term.replace(/[%_\\]/g, '\\$&')}%`),
          sql<boolean>`to_tsvector('simple', v.title || ' ' || v.content_text) @@ plainto_tsquery('simple', ${term})`,
        ]),
      );
    }
    const total = await q.select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
    const ids = await q.select(['a.id']).orderBy('a.key').limit(f.limit).offset(f.offset).execute();
    const views = await this.viewsByIds(ctx, ids.map((r) => r.id));
    return { total: Number(total.n), items: ids.map((r) => views.get(r.id)!) };
  }

  async versions(ctx: ProjectContext, key: string): Promise<ArtifactVersionView[]> {
    const a = await this.db
      .selectFrom('artifacts as a')
      .innerJoin('item_types as t', 't.id', 'a.item_type_id')
      .select(['a.id', 'a.key', 't.key as type_key'])
      .where('a.project_id', '=', ctx.projectId)
      .where('a.key', '=', key)
      .orderBy(sql`a.deleted_at is null`, 'desc')
      .orderBy('a.deleted_at', 'desc')
      .executeTakeFirst();
    if (!a) throw notFound(`artifact ${key}`);
    const rows = await this.versionQuery().where('v.artifact_id', '=', a.id).orderBy('v.version_number', 'desc').execute();
    return rows.map((v) => this.versionView(a, a.type_key, v));
  }

  async version(ctx: ProjectContext, key: string, n: number): Promise<ArtifactVersionView> {
    const all = await this.versions(ctx, key);
    const v = all.find((x) => x.versionNumber === n);
    if (!v) throw notFound(`version ${n} of ${key}`);
    return v;
  }

  // ------------------------------------------------------------------ writes

  /** Allocate the next permanent key for a prefix. Counters never go back, so keys are never reused. */
  private async allocateKey(trx: Tx, projectId: string, prefix: string): Promise<string> {
    const row = await trx
      .insertInto('id_counters')
      .values({ project_id: projectId, prefix, last_value: 1 })
      .onConflict((oc) => oc.columns(['project_id', 'prefix']).doUpdateSet({ last_value: sql`id_counters.last_value + 1` }))
      .returning('last_value')
      .executeTakeFirstOrThrow();
    return formatKey(prefix, Number(row.last_value));
  }

  /** IDs that can never be used again: those of items deleted in a published project. */
  async retiredKeys(ctx: ProjectContext): Promise<string[]> {
    const p = await this.db.selectFrom('projects').select('published_at').where('id', '=', ctx.projectId).executeTakeFirstOrThrow();
    if (!p.published_at) return [];
    const rows = await sql<{ key: string }>`
      SELECT DISTINCT d.key FROM artifacts d
       WHERE d.project_id = ${ctx.projectId} AND d.deleted_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM artifacts l WHERE l.project_id = d.project_id AND l.key = d.key AND l.deleted_at IS NULL)
       ORDER BY d.key`.execute(this.db);
    return rows.rows.map((r) => r.key);
  }

  private async isPublished(trx: Tx, projectId: string): Promise<boolean> {
    const p = await trx.selectFrom('projects').select('published_at').where('id', '=', projectId).executeTakeFirstOrThrow();
    return p.published_at !== null;
  }

  /**
   * Before publication the counter for a prefix follows the highest live number, so
   * deleting or renumbering the last item frees its number. After publication it
   * never moves back (the database refuses), so nothing is reused.
   */
  private async resyncCounter(trx: Tx, projectId: string, prefix: string): Promise<void> {
    if (await this.isPublished(trx, projectId)) return;
    // Lock the counter first, so the max below sees every item created before us.
    const counter = await trx.selectFrom('id_counters').select('last_value').where('project_id', '=', projectId).where('prefix', '=', prefix).forUpdate().executeTakeFirst();
    if (!counter) return;
    const max = await sql<{ n: number | null }>`
      SELECT max(split_part(key, '-', 2)::bigint) AS n FROM artifacts
       WHERE project_id = ${projectId} AND deleted_at IS NULL AND split_part(key, '-', 1) = ${prefix}`.execute(trx);
    const n = Number(max.rows[0]?.n ?? 0);
    if (n !== Number(counter.last_value)) {
      await trx.updateTable('id_counters').set({ last_value: n }).where('project_id', '=', projectId).where('prefix', '=', prefix).execute();
    }
  }

  /**
   * Change an item's ID. Admins only, and only until the project is published (its
   * first baseline). The prefix stays that of the item type, and no other live item
   * may hold the new ID. The item's versions, links and document places follow it,
   * because they point at the item, not at its ID.
   */
  async renumber(ctx: ActorCtx, key: string, newKey: string, reason: string): Promise<ArtifactView> {
    if (!roleAllows(ctx.role, 'artifact.renumber')) throw forbidden('only a project admin can change IDs');
    await this.db.transaction().execute(async (trx) => {
      // Serialise against the first baseline, which publishes the project.
      const p = await trx.selectFrom('projects').select('published_at').where('id', '=', ctx.projectId).forUpdate().executeTakeFirstOrThrow();
      if (p.published_at) throw conflict(`IDs are frozen: the project was published on ${p.published_at.toISOString()} (first baseline)`);
      const a = await trx
        .selectFrom('artifacts')
        .selectAll()
        .where('project_id', '=', ctx.projectId)
        .where('key', '=', key)
        .where('deleted_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (!a) throw notFound(`artifact ${key}`);
      if (newKey === key) return;
      const type = await this.itemTypes.getById(a.item_type_id, trx);
      if (!newKey.startsWith(`${type.prefix}-`)) throw unprocessable(`the new ID must keep the prefix ${type.prefix}`);
      if (Number(newKey.slice(type.prefix.length + 1)) < 1) throw unprocessable('numbers start at 1');
      const holder = await trx
        .selectFrom('artifacts')
        .select('id')
        .where('project_id', '=', ctx.projectId)
        .where('key', '=', newKey)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (holder) {
        // Say which item holds it and where, so the user can go and look.
        const h = await trx
          .selectFrom('artifacts as a')
          .innerJoin('artifact_versions as v', 'v.id', 'a.current_version_id')
          .innerJoin('item_types as t', 't.id', 'a.item_type_id')
          .select(['a.key', 'v.title', 'v.status', 't.key as item_type'])
          .where('a.id', '=', holder.id)
          .executeTakeFirstOrThrow();
        const docs = await trx
          .selectFrom('document_nodes as n')
          .innerJoin('documents as d', 'd.id', 'n.document_id')
          .select(['d.id', 'd.title'])
          .where('n.artifact_id', '=', holder.id)
          .where('n.removed_at', 'is', null)
          .where('d.deleted_at', 'is', null)
          .execute();
        const where = docs.length ? `in ${docs.map((d) => `"${d.title}"`).join(', ')}` : 'not placed in any document (it may have been removed from a document but not deleted)';
        throw conflict(`${newKey} is already used by "${h.title}" (${h.status}), ${where}. Open it to delete it or give it another ID first.`, {
          holder: { key: h.key, title: h.title, status: h.status, itemType: h.item_type, deleted: false, documents: docs },
        });
      }
      await trx.updateTable('artifacts').set({ key: newKey }).where('id', '=', a.id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'artifact.renumbered',
        entityType: 'artifact',
        entityId: newKey,
        before: { key },
        after: { key: newKey },
        reason,
      });
      // A higher number moves the counter up; freeing the top number moves it down.
      await trx
        .insertInto('id_counters')
        .values({ project_id: ctx.projectId, prefix: type.prefix, last_value: 0 })
        .onConflict((oc) => oc.columns(['project_id', 'prefix']).doNothing())
        .execute();
      await this.resyncCounter(trx, ctx.projectId, type.prefix);
    });
    return this.get(ctx, newKey);
  }

  /**
   * Phase 4 variants: an applicability rule must parse and name only features of
   * this project's feature model. Stored normalised (trimmed); empty means "all".
   */
  async checkApplicability(trx: Tx, projectId: string, rule: string | null | undefined): Promise<string | null> {
    const r = rule?.trim();
    if (!r) return null;
    let used: Set<string>;
    try {
      used = featuresIn(parseApplicability(r));
    } catch (e) {
      throw unprocessable(`applicability rule: ${(e as Error).message}`);
    }
    if (used.size) {
      const known = await trx.selectFrom('features').select('key').where('project_id', '=', projectId).where('key', 'in', [...used]).execute();
      const missing = [...used].filter((k) => !known.some((x) => x.key === k));
      if (missing.length) throw unprocessable(`applicability rule names unknown feature(s): ${missing.join(', ')}`);
    }
    return r;
  }

  private assertStatus(type: LoadedItemType, status: string): void {
    if (!type.definition.statuses.includes(status)) {
      throw unprocessable(`status "${status}" is not valid for ${type.key}`, { allowed: type.definition.statuses });
    }
  }

  private hashOf(type: LoadedItemType, f: VersionFields): string {
    return artifactContentHash({ title: f.title, content: f.content, attributes: f.attributes, semanticKeys: semanticAttributeKeys(type.definition) });
  }

  /** Create an artifact (version 1) inside the caller's transaction. */
  async createInTx(trx: Tx, ctx: ActorCtx, input: CreateArtifactInput): Promise<{ id: string; key: string }> {
    const type = await this.itemTypes.getByKey(ctx.projectId, input.itemType, trx);
    const status = input.status ?? type.definition.initialStatus;
    this.assertStatus(type, status);
    if (type.definition.lockedStatuses.includes(status) && !roleAllows(ctx.role, 'artifact.edit_locked')) {
      throw forbidden(`only users who may edit locked items can create an artifact in status ${status}`);
    }
    const attrs = validateAttributes(type.definition, input.attributes ?? {});
    if (!attrs.ok) throw unprocessable('invalid attributes', attrs.errors);
    const fields: VersionFields = {
      title: input.title,
      content: input.content ?? EMPTY_DOC,
      status,
      priority: input.priority ?? null,
      attributes: attrs.value,
      applicability: await this.checkApplicability(trx, ctx.projectId, input.applicability),
    };
    const key = await this.allocateKey(trx, ctx.projectId, type.prefix);
    const artifactId = randomUUID();
    const versionId = randomUUID();
    const hash = this.hashOf(type, fields);
    // Version first: the artifact's head pointer must reference an existing version.
    await trx
      .insertInto('artifact_versions')
      .values({
        id: versionId,
        artifact_id: artifactId,
        version_number: 1,
        item_type_schema_version: type.schemaVersion,
        title: fields.title,
        content: json(fields.content),
        content_text: richTextToPlain(fields.content),
        status: fields.status,
        priority: fields.priority,
        custom_attributes: json(fields.attributes),
        content_hash: hash,
        applicability: fields.applicability,
        created_by: ctx.actorId,
      })
      .execute();
    await trx
      .insertInto('artifacts')
      .values({
        id: artifactId,
        project_id: ctx.projectId,
        key,
        item_type_id: type.id,
        current_version_id: versionId,
        version_number: 1,
        created_by: ctx.actorId,
        updated_by: ctx.actorId,
      })
      .execute();
    await this.audit.append(trx, {
      projectId: ctx.projectId,
      actorId: ctx.actorId,
      action: 'artifact.created',
      entityType: 'artifact',
      entityId: key,
      after: { itemType: type.key, ...auditSummary(1, fields, hash) },
    });
    return { id: artifactId, key };
  }

  async create(ctx: ActorCtx, input: CreateArtifactInput): Promise<ArtifactView> {
    const { key } = await this.db.transaction().execute((trx) => this.createInTx(trx, ctx, input));
    return this.get(ctx, key);
  }

  /**
   * Update = append a new immutable version and move the head pointer, in one
   * transaction with the audit entry. `expectedVersion` is the client's ETag.
   */
  async update(ctx: ActorCtx, key: string, expectedVersion: number, input: UpdateArtifactInput): Promise<ArtifactView> {
    await this.db.transaction().execute((trx) => this.updateInTx(trx, ctx, key, expectedVersion, input));
    return this.get(ctx, key);
  }

  /**
   * Many edits in one transaction (grid fill and paste): either every item gets
   * its new version and audit entry, or nothing changes. Items the edit would not change are skipped.
   */
  async batchUpdate(ctx: ActorCtx, input: BatchUpdateArtifactsInput): Promise<{ updated: string[]; unchanged: string[] }> {
    const updated: string[] = [];
    const unchanged: string[] = [];
    await this.db.transaction().execute(async (trx) => {
      for (const item of input.items) {
        const changed = await this.updateInTx(trx, ctx, item.key, item.version, { ...item.patch, reason: input.reason });
        (changed ? updated : unchanged).push(item.key);
      }
    });
    return { updated, unchanged };
  }

  /** One edit inside the caller's transaction. Returns false when nothing changes (no new version). */
  async updateInTx(trx: Tx, ctx: ActorCtx, key: string, expectedVersion: number, input: UpdateArtifactInput): Promise<boolean> {
    const a = await trx.selectFrom('artifacts').selectAll().where('project_id', '=', ctx.projectId).where('key', '=', key).orderBy(liveFirst).orderBy('deleted_at', 'desc').forUpdate().executeTakeFirst();
    if (!a) throw notFound(`artifact ${key}`);
    if (a.deleted_at) throw conflict(`artifact ${key} is deleted`);
    if (a.version_number !== expectedVersion) {
      throw preconditionFailed(`artifact ${key} is at version ${a.version_number}, you edited version ${expectedVersion}`, { currentVersion: a.version_number });
    }
    const type = await this.itemTypes.getById(a.item_type_id, trx);
    const cur = await trx.selectFrom('artifact_versions').selectAll().where('id', '=', a.current_version_id).executeTakeFirstOrThrow();
    const locked = type.definition.lockedStatuses;
    const nextStatus = input.status ?? cur.status;
    this.assertStatus(type, nextStatus);
    if ((locked.includes(cur.status) || locked.includes(nextStatus)) && !roleAllows(ctx.role, 'artifact.edit_locked')) {
      throw forbidden(`${key} is ${locked.includes(cur.status) ? `locked in status ${cur.status}` : `moving into locked status ${nextStatus}`}`);
    }
    const transitioning = nextStatus !== cur.status;
    if (transitioning) {
      const problem = checkTransition(type.definition, cur.status, nextStatus);
      if (problem) throw unprocessable(`${key}: ${problem}`);
    }
    const prevAttrs = cur.custom_attributes;
    const merged: Record<string, unknown> = { ...prevAttrs };
    for (const [k, v] of Object.entries(input.attributes ?? {})) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    const attrs = validateAttributes(type.definition, merged, prevAttrs);
    if (!attrs.ok) throw unprocessable('invalid attributes', attrs.errors);
    const prev: VersionFields = {
      title: cur.title,
      content: cur.content as RichTextDoc,
      status: cur.status,
      priority: cur.priority as Priority | null,
      attributes: prevAttrs,
      applicability: cur.applicability ?? null,
    };
    const next: VersionFields = {
      title: input.title ?? cur.title,
      content: input.content ?? prev.content,
      status: nextStatus,
      priority: input.priority === undefined ? prev.priority : input.priority,
      attributes: attrs.value,
      applicability:
        input.applicability === undefined || (input.applicability ?? null) === prev.applicability
          ? prev.applicability
          : await this.checkApplicability(trx, ctx.projectId, input.applicability),
    };
    if (canonicalJson(prev) === canonicalJson(next)) return false; // no-op: no new version
    // Section 4.3: guard conditions and the Electronic Signature an entry rule asks for.
    const entryRule = transitioning ? type.definition.entryRules[nextStatus] : undefined;
    if (entryRule?.requireMandatoryAttributes && (!next.title.trim() || !richTextToPlain(next.content).trim())) {
      throw unprocessable(`${key}: cannot move to "${nextStatus}" with an empty title or body`);
    }
    if (entryRule?.requireNoSuspectLinks) {
      const counts = (await this.links.countsFor([a.id], trx)).get(a.id);
      if (counts && counts.suspect > 0) {
        throw conflict(`${key}: cannot move to "${nextStatus}" while ${counts.suspect} linked item(s) are suspect; clear them first`);
      }
    }
    if (entryRule?.requireSignature) {
      if (!roleAllows(ctx.role, 'signature.create')) throw forbidden(`role ${ctx.role} cannot sign (signature.create)`);
      if (!input.signature || input.signature.meaning !== entryRule.requireSignature) {
        throw unprocessable(`${key}: moving to "${nextStatus}" requires a "${entryRule.requireSignature}" signature`);
      }
    }
    const n = a.version_number + 1;
    const versionId = randomUUID();
    const hash = this.hashOf(type, next);
    await trx
      .insertInto('artifact_versions')
      .values({
        id: versionId,
        artifact_id: a.id,
        version_number: n,
        item_type_schema_version: type.schemaVersion,
        title: next.title,
        content: json(next.content),
        content_text: richTextToPlain(next.content),
        status: next.status,
        priority: next.priority,
        custom_attributes: json(next.attributes),
        content_hash: hash,
        applicability: next.applicability,
        change_reason: input.reason ?? null,
        created_by: ctx.actorId,
      })
      .execute();
    await trx
      .updateTable('artifacts')
      .set({ current_version_id: versionId, version_number: n, updated_at: new Date(), updated_by: ctx.actorId })
      .where('id', '=', a.id)
      .execute();
    const changed = (Object.keys(next) as (keyof VersionFields)[]).filter((k) => canonicalJson(prev[k]) !== canonicalJson(next[k]));
    const semanticChange = hash !== cur.content_hash.trim();
    await this.audit.append(trx, {
      projectId: ctx.projectId,
      actorId: ctx.actorId,
      action: 'artifact.updated',
      entityType: 'artifact',
      entityId: key,
      before: auditSummary(a.version_number, prev, cur.content_hash.trim()),
      after: { ...auditSummary(n, next, hash), changed, semanticChange },
      reason: input.reason,
    });
    // Section 4.1: a semantic change makes the item's links suspect, in this same transaction.
    if (semanticChange) await this.links.propagateSuspect(trx, ctx, { id: a.id, key, versionNumber: n, hash });
    if (entryRule?.requireSignature && input.signature) {
      // Bound to this exact new version (Section 4.3): entityId is the version just created.
      await this.signatures.sign(trx, {
        projectId: ctx.projectId,
        userId: ctx.actorId,
        meaning: input.signature.meaning,
        entityType: 'artifact_version',
        entityId: versionId,
        entityHash: hash,
        reauthToken: input.signature.reauthToken,
        comment: input.signature.comment,
      });
    }
    return true;
  }

  /**
   * Soft delete. All versions are kept. Once the project is published the key is
   * retired for good; before that the number can be given out again.
   * An artifact still placed in a document must be removed from it first.
   */
  async softDeleteInTx(trx: Tx, ctx: ActorCtx, key: string, reason: string, expectedVersion?: number): Promise<void> {
    const a = await trx.selectFrom('artifacts').selectAll().where('project_id', '=', ctx.projectId).where('key', '=', key).orderBy(liveFirst).orderBy('deleted_at', 'desc').forUpdate().executeTakeFirst();
    if (!a) throw notFound(`artifact ${key}`);
    if (a.deleted_at) throw conflict(`artifact ${key} is already deleted`);
    if (expectedVersion !== undefined && a.version_number !== expectedVersion) {
      throw preconditionFailed(`artifact ${key} is at version ${a.version_number}`, { currentVersion: a.version_number });
    }
    const type = await this.itemTypes.getById(a.item_type_id, trx);
    const cur = await trx.selectFrom('artifact_versions').select(['status', 'title']).where('id', '=', a.current_version_id).executeTakeFirstOrThrow();
    if (type.definition.lockedStatuses.includes(cur.status) && !roleAllows(ctx.role, 'artifact.edit_locked')) {
      throw forbidden(`${key} is locked in status ${cur.status}`);
    }
    const placed = await trx
      .selectFrom('document_nodes as n')
      .innerJoin('documents as d', 'd.id', 'n.document_id')
      .select(['d.id', 'd.title'])
      .where('n.artifact_id', '=', a.id)
      .where('n.removed_at', 'is', null)
      .where('d.deleted_at', 'is', null)
      .execute();
    if (placed.length) throw conflict(`${key} is still used in ${placed.length} document(s); remove it from them first`, { documents: placed });
    const now = new Date();
    await trx.updateTable('artifacts').set({ deleted_at: now, deleted_by: ctx.actorId, updated_at: now, updated_by: ctx.actorId }).where('id', '=', a.id).execute();
    await this.audit.append(trx, {
      projectId: ctx.projectId,
      actorId: ctx.actorId,
      action: 'artifact.deleted',
      entityType: 'artifact',
      entityId: key,
      before: { versionNumber: a.version_number, title: cur.title, status: cur.status },
      after: { deletedAt: now.toISOString() },
      reason,
    });
    await this.links.removeForArtifact(trx, ctx, { id: a.id, key }, reason);
    // Before publication a deleted item does not keep its number.
    await this.resyncCounter(trx, ctx.projectId, type.prefix);
  }

  async softDelete(ctx: ActorCtx, key: string, reason: string, expectedVersion?: number): Promise<ArtifactView> {
    await this.db.transaction().execute((trx) => this.softDeleteInTx(trx, ctx, key, reason, expectedVersion));
    return this.get(ctx, key);
  }
}
