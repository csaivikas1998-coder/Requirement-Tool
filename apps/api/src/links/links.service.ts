import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { roleAllows, type ArtifactLinksView, type ArtifactRef, type CreateLinkInput, type LinkView } from '@rm/domain';
import { DATABASE, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { conflict, forbidden, notFound, preconditionFailed, unprocessable } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

export interface ActorCtx extends ProjectContext {
  actorId: string;
}

export interface LinkFilter {
  artifactKey?: string;
  linkType?: string;
  suspect?: boolean;
  includeDeleted?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class LinksService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------------ reads

  /** Links with both ends' current state and the versions the link last saw. */
  private linkQuery(trx?: Tx | Database) {
    return (trx ?? this.db)
      .selectFrom('links as l')
      .innerJoin('link_types as lt', 'lt.id', 'l.link_type_id')
      .innerJoin('artifacts as sa', 'sa.id', 'l.source_id')
      .innerJoin('artifact_versions as sv', 'sv.id', 'sa.current_version_id')
      .innerJoin('item_types as st', 'st.id', 'sa.item_type_id')
      .innerJoin('artifact_versions as stv', 'stv.id', 'l.source_version_id')
      .innerJoin('artifacts as ta', 'ta.id', 'l.target_id')
      .innerJoin('artifact_versions as tv', 'tv.id', 'ta.current_version_id')
      .innerJoin('item_types as tt', 'tt.id', 'ta.item_type_id')
      .innerJoin('artifact_versions as ttv', 'ttv.id', 'l.target_version_id')
      .innerJoin('users as u', 'u.id', 'l.created_by')
      .select([
        'l.id',
        'l.project_id',
        'l.is_suspect',
        'l.suspect_since',
        'l.version_number',
        'l.created_at',
        'l.updated_at',
        'l.deleted_at',
        'l.source_content_hash',
        'l.target_content_hash',
        'lt.key as type_key',
        'lt.name as type_name',
        'lt.reverse_name as type_reverse',
        'sa.id as s_id',
        'sa.key as s_key',
        'sa.deleted_at as s_deleted',
        'sa.version_number as s_ver',
        'sv.title as s_title',
        'sv.status as s_status',
        'sv.content_hash as s_hash',
        'st.key as s_type',
        'stv.version_number as s_tracked',
        'ta.id as t_id',
        'ta.key as t_key',
        'ta.deleted_at as t_deleted',
        'ta.version_number as t_ver',
        'tv.title as t_title',
        'tv.status as t_status',
        'tv.content_hash as t_hash',
        'tt.key as t_type',
        'ttv.version_number as t_tracked',
        'u.username',
      ]);
  }

  private toView(r: Awaited<ReturnType<ReturnType<LinksService['linkQuery']>['executeTakeFirstOrThrow']>>): LinkView {
    return {
      id: r.id,
      linkType: r.type_key,
      name: r.type_name,
      reverseName: r.type_reverse,
      source: { id: r.s_id, key: r.s_key, title: r.s_title, itemType: r.s_type, status: r.s_status, versionNumber: r.s_ver, deleted: !!r.s_deleted },
      target: { id: r.t_id, key: r.t_key, title: r.t_title, itemType: r.t_type, status: r.t_status, versionNumber: r.t_ver, deleted: !!r.t_deleted },
      sourceTrackedVersion: r.s_tracked,
      targetTrackedVersion: r.t_tracked,
      sourceChanged: r.s_hash.trim() !== r.source_content_hash.trim(),
      targetChanged: r.t_hash.trim() !== r.target_content_hash.trim(),
      isSuspect: r.is_suspect,
      suspectSince: r.suspect_since ? r.suspect_since.toISOString() : null,
      versionNumber: r.version_number,
      createdAt: r.created_at.toISOString(),
      createdBy: r.username,
      updatedAt: r.updated_at.toISOString(),
      deletedAt: r.deleted_at ? r.deleted_at.toISOString() : null,
    };
  }

  async get(ctx: ProjectContext, id: string, trx?: Tx): Promise<LinkView> {
    if (!UUID_RE.test(id)) throw notFound(`link ${id}`);
    const r = await this.linkQuery(trx).where('l.id', '=', id).where('l.project_id', '=', ctx.projectId).executeTakeFirst();
    if (!r) throw notFound(`link ${id}`);
    return this.toView(r);
  }

  async list(ctx: ProjectContext, f: LinkFilter): Promise<LinkView[]> {
    let q = this.linkQuery().where('l.project_id', '=', ctx.projectId);
    if (!f.includeDeleted) q = q.where('l.deleted_at', 'is', null);
    if (f.linkType) q = q.where('lt.key', '=', f.linkType);
    if (f.suspect !== undefined) q = q.where('l.is_suspect', '=', f.suspect);
    if (f.artifactKey) q = q.where((eb) => eb.or([eb('sa.key', '=', f.artifactKey!), eb('ta.key', '=', f.artifactKey!)]));
    const rows = await q.orderBy('sa.key').orderBy('lt.key').orderBy('ta.key').limit(5000).execute();
    return rows.map((r) => this.toView(r));
  }

  async forArtifact(ctx: ProjectContext, key: string): Promise<ArtifactLinksView> {
    const a = await this.db.selectFrom('artifacts').select('id').where('project_id', '=', ctx.projectId).where('key', '=', key).where('deleted_at', 'is', null).executeTakeFirst();
    if (!a) throw notFound(`artifact ${key}`);
    const rows = await this.linkQuery()
      .where('l.deleted_at', 'is', null)
      .where((eb) => eb.or([eb('l.source_id', '=', a.id), eb('l.target_id', '=', a.id)]))
      .orderBy('lt.key')
      .orderBy('sa.key')
      .orderBy('ta.key')
      .execute();
    const views = rows.map((r) => this.toView(r));
    return { outgoing: views.filter((v) => v.source.id === a.id), incoming: views.filter((v) => v.target.id === a.id) };
  }

  /** Live link counts per artifact, for document trees. */
  async countsFor(ids: string[], trx?: Tx | Database): Promise<Map<string, { outgoing: number; incoming: number; suspect: number }>> {
    const out = new Map<string, { outgoing: number; incoming: number; suspect: number }>();
    if (ids.length === 0) return out;
    const rows = await sql<{ artifact_id: string; outgoing: number; incoming: number; suspect: number }>`
      SELECT x.artifact_id,
             count(*) FILTER (WHERE x.dir = 'out')::int AS outgoing,
             count(*) FILTER (WHERE x.dir = 'in')::int AS incoming,
             count(*) FILTER (WHERE x.is_suspect)::int AS suspect
      FROM (
        SELECT source_id AS artifact_id, 'out' AS dir, is_suspect FROM links WHERE deleted_at IS NULL AND source_id = ANY(${ids}::uuid[])
        UNION ALL
        SELECT target_id, 'in', is_suspect FROM links WHERE deleted_at IS NULL AND target_id = ANY(${ids}::uuid[])
      ) x
      GROUP BY x.artifact_id`.execute(trx ?? this.db);
    for (const r of rows.rows) out.set(r.artifact_id, { outgoing: r.outgoing, incoming: r.incoming, suspect: r.suspect });
    return out;
  }

  /** Artifact identities for impact trees and matrices. */
  async refs(ids: string[], trx?: Tx | Database): Promise<Map<string, ArtifactRef>> {
    const out = new Map<string, ArtifactRef>();
    if (ids.length === 0) return out;
    const rows = await (trx ?? this.db)
      .selectFrom('artifacts as a')
      .innerJoin('artifact_versions as v', 'v.id', 'a.current_version_id')
      .innerJoin('item_types as t', 't.id', 'a.item_type_id')
      .select(['a.id', 'a.key', 'a.version_number', 'a.deleted_at', 'v.title', 'v.status', 't.key as type_key'])
      .where('a.id', 'in', ids)
      .execute();
    for (const r of rows) {
      out.set(r.id, { id: r.id, key: r.key, title: r.title, itemType: r.type_key, status: r.status, versionNumber: r.version_number, deleted: !!r.deleted_at });
    }
    return out;
  }

  // ------------------------------------------------------------------ writes

  private async lockArtifacts(trx: Tx, projectId: string, where: { ids?: string[]; keys?: string[] }) {
    let q = trx
      .selectFrom('artifacts as a')
      .innerJoin('artifact_versions as v', 'v.id', 'a.current_version_id')
      .innerJoin('item_types as t', 't.id', 'a.item_type_id')
      .select(['a.id', 'a.key', 'a.deleted_at', 'a.current_version_id', 'a.version_number', 'v.content_hash', 'v.status', 't.definition'])
      .where('a.project_id', '=', projectId);
    if (where.ids) q = q.where('a.id', 'in', where.ids);
    if (where.keys) q = q.where('a.key', 'in', where.keys);
    // Artifacts before links, in id order: the same order artifact edits use.
    return q.orderBy('a.id').forShare('a').execute();
  }

  private assertSourceEditable(ctx: ActorCtx, source: { key: string; status: string; definition: unknown }, verb: string): void {
    const locked = ((source.definition as { lockedStatuses?: string[] }).lockedStatuses ?? []).includes(source.status);
    if (locked && !roleAllows(ctx.role, 'artifact.edit_locked')) {
      throw forbidden(`${source.key} is locked in status ${source.status}; only users who may edit locked items can ${verb} its links`);
    }
  }

  async create(ctx: ActorCtx, input: CreateLinkInput): Promise<LinkView> {
    const id = await this.db.transaction().execute((trx) => this.createInTx(trx, ctx, input));
    return this.get(ctx, id);
  }

  /** Create a link inside the caller's transaction (imports). Returns the new link's id. */
  async createInTx(trx: Tx, ctx: ActorCtx, input: CreateLinkInput): Promise<string> {
    {
      const lt = await trx.selectFrom('link_types').selectAll().where('project_id', '=', ctx.projectId).where('key', '=', input.linkType).executeTakeFirst();
      if (!lt) throw notFound(`link type ${input.linkType}`);
      if (lt.retired) throw unprocessable(`link type ${input.linkType} is retired`);
      const ends = await this.lockArtifacts(trx, ctx.projectId, { keys: [input.sourceKey, input.targetKey] });
      // Before publication a deleted item's ID can be given to another item, so a key
      // may match a deleted row and a live one: the live item owns the ID.
      const byKey = (k: string) => ends.find((e) => e.key === k && !e.deleted_at) ?? ends.find((e) => e.key === k);
      const source = byKey(input.sourceKey);
      const target = byKey(input.targetKey);
      if (!source) throw notFound(`artifact ${input.sourceKey}`);
      if (!target) throw notFound(`artifact ${input.targetKey}`);
      if (source.deleted_at || target.deleted_at) throw conflict(`${source.deleted_at ? source.key : target.key} is deleted`);
      this.assertSourceEditable(ctx, source, 'create');
      const dup = await trx
        .selectFrom('links')
        .select('id')
        .where('source_id', '=', source.id)
        .where('target_id', '=', target.id)
        .where('link_type_id', '=', lt.id)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (dup) throw conflict(`${source.key} already ${lt.name} ${target.key}`, { linkId: dup.id });
      const row = await trx
        .insertInto('links')
        .values({
          project_id: ctx.projectId,
          link_type_id: lt.id,
          source_id: source.id,
          target_id: target.id,
          source_version_id: source.current_version_id,
          source_content_hash: source.content_hash,
          target_version_id: target.current_version_id,
          target_content_hash: target.content_hash,
          created_by: ctx.actorId,
          updated_by: ctx.actorId,
        })
        .returning(['id'])
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'link.created',
        entityType: 'link',
        entityId: row.id,
        after: { linkType: lt.key, source: source.key, target: target.key, sourceVersion: source.version_number, targetVersion: target.version_number },
        reason: input.reason,
      });
      return row.id;
    }
  }

  async remove(ctx: ActorCtx, id: string, expected: number, reason: string): Promise<LinkView> {
    if (!UUID_RE.test(id)) throw notFound(`link ${id}`);
    await this.db.transaction().execute(async (trx) => {
      const pre = await trx.selectFrom('links').select(['source_id', 'target_id']).where('id', '=', id).where('project_id', '=', ctx.projectId).executeTakeFirst();
      if (!pre) throw notFound(`link ${id}`);
      const ends = await this.lockArtifacts(trx, ctx.projectId, { ids: [pre.source_id, pre.target_id] });
      const l = await trx.selectFrom('links').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (l.deleted_at) throw conflict('link is already deleted');
      if (l.version_number !== expected) throw preconditionFailed(`link changed since you loaded it (now version ${l.version_number})`, { currentVersion: l.version_number });
      const source = ends.find((e) => e.id === l.source_id)!;
      const target = ends.find((e) => e.id === l.target_id)!;
      this.assertSourceEditable(ctx, source, 'delete');
      const now = new Date();
      await trx
        .updateTable('links')
        .set({ deleted_at: now, deleted_by: ctx.actorId, updated_at: now, updated_by: ctx.actorId, version_number: l.version_number + 1 })
        .where('id', '=', id)
        .execute();
      const lt = await trx.selectFrom('link_types').select('key').where('id', '=', l.link_type_id).executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'link.deleted',
        entityType: 'link',
        entityId: id,
        before: { linkType: lt.key, source: source.key, target: target.key, isSuspect: l.is_suspect },
        after: { deletedAt: now.toISOString() },
        reason,
      });
    });
    return this.get(ctx, id);
  }

  /**
   * Explicit review of a suspect link (section 4.1): re-point the link at both
   * ends' current versions, clear the flag and record the rationale.
   */
  async clearSuspect(ctx: ActorCtx, id: string, expected: number, rationale: string): Promise<LinkView> {
    if (!UUID_RE.test(id)) throw notFound(`link ${id}`);
    await this.db.transaction().execute(async (trx) => {
      const pre = await trx.selectFrom('links').select(['source_id', 'target_id']).where('id', '=', id).where('project_id', '=', ctx.projectId).executeTakeFirst();
      if (!pre) throw notFound(`link ${id}`);
      const ends = await this.lockArtifacts(trx, ctx.projectId, { ids: [pre.source_id, pre.target_id] });
      const l = await trx.selectFrom('links').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (l.deleted_at) throw conflict('link is deleted');
      if (l.version_number !== expected) throw preconditionFailed(`link changed since you loaded it (now version ${l.version_number})`, { currentVersion: l.version_number });
      if (!l.is_suspect) throw conflict('link is not suspect');
      const source = ends.find((e) => e.id === l.source_id)!;
      const target = ends.find((e) => e.id === l.target_id)!;
      const tracked = await trx
        .selectFrom('artifact_versions')
        .select(['id', 'version_number'])
        .where('id', 'in', [l.source_version_id, l.target_version_id])
        .execute();
      const vn = (vid: string) => tracked.find((t) => t.id === vid)!.version_number;
      const now = new Date();
      await trx
        .updateTable('links')
        .set({
          is_suspect: false,
          suspect_since: null,
          source_version_id: source.current_version_id,
          source_content_hash: source.content_hash,
          target_version_id: target.current_version_id,
          target_content_hash: target.content_hash,
          version_number: l.version_number + 1,
          updated_at: now,
          updated_by: ctx.actorId,
        })
        .where('id', '=', id)
        .execute();
      const lt = await trx.selectFrom('link_types').select('key').where('id', '=', l.link_type_id).executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'link.suspect_cleared',
        entityType: 'link',
        entityId: id,
        before: {
          linkType: lt.key,
          source: source.key,
          target: target.key,
          isSuspect: true,
          suspectSince: l.suspect_since?.toISOString() ?? null,
          sourceVersion: vn(l.source_version_id),
          targetVersion: vn(l.target_version_id),
        },
        after: { isSuspect: false, sourceVersion: source.version_number, targetVersion: target.version_number },
        reason: rationale,
      });
    });
    return this.get(ctx, id);
  }

  /**
   * Called inside the artifact's update transaction after a semantic change:
   * flag every live link whose tracked hash of this end differs from the new hash,
   * where the link type asks for it. One audit entry per flagged link.
   */
  async propagateSuspect(trx: Tx, ctx: ActorCtx, artifact: { id: string; key: string; versionNumber: number; hash: string }): Promise<string[]> {
    const now = new Date();
    const flagged = await sql<{ id: string; source_id: string; target_id: string; type_key: string; version_number: number }>`
      UPDATE links l
         SET is_suspect = true, suspect_since = ${now}, version_number = l.version_number + 1, updated_at = ${now}, updated_by = ${ctx.actorId}
        FROM link_types t
       WHERE t.id = l.link_type_id
         AND l.deleted_at IS NULL
         AND NOT l.is_suspect
         AND (
               (l.target_id = ${artifact.id} AND t.suspect_on_target_change AND l.target_content_hash <> ${artifact.hash})
            OR (l.source_id = ${artifact.id} AND t.suspect_on_source_change AND l.source_content_hash <> ${artifact.hash})
         )
      RETURNING l.id, l.source_id, l.target_id, t.key AS type_key, l.version_number`.execute(trx);
    if (flagged.rows.length === 0) return [];
    const otherIds = flagged.rows.map((r) => (r.source_id === artifact.id ? r.target_id : r.source_id));
    const keys = new Map(
      (await trx.selectFrom('artifacts').select(['id', 'key']).where('id', 'in', otherIds).execute()).map((r) => [r.id, r.key]),
    );
    const sorted = [...flagged.rows].sort((a, b) => a.id.localeCompare(b.id));
    for (const r of sorted) {
      const changedEnd = r.source_id === artifact.id ? 'source' : 'target';
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'link.suspect_flagged',
        entityType: 'link',
        entityId: r.id,
        before: { isSuspect: false },
        after: {
          isSuspect: true,
          linkType: r.type_key,
          source: r.source_id === artifact.id ? artifact.key : keys.get(r.source_id),
          target: r.target_id === artifact.id ? artifact.key : keys.get(r.target_id),
          changedEnd,
          changedArtifact: artifact.key,
          changedToVersion: artifact.versionNumber,
        },
        reason: `${artifact.key} changed (v${artifact.versionNumber})`,
      });
    }
    return sorted.map((r) => r.id);
  }

  /** Called inside an artifact's soft-delete transaction: its live links are soft-deleted with the same reason. */
  async removeForArtifact(trx: Tx, ctx: ActorCtx, artifact: { id: string; key: string }, reason: string): Promise<string[]> {
    const now = new Date();
    const rows = await sql<{ id: string; source_id: string; target_id: string; type_key: string; is_suspect: boolean }>`
      UPDATE links l
         SET deleted_at = ${now}, deleted_by = ${ctx.actorId}, updated_at = ${now}, updated_by = ${ctx.actorId}, version_number = l.version_number + 1
        FROM link_types t
       WHERE t.id = l.link_type_id AND l.deleted_at IS NULL AND (l.source_id = ${artifact.id} OR l.target_id = ${artifact.id})
      RETURNING l.id, l.source_id, l.target_id, t.key AS type_key, l.is_suspect`.execute(trx);
    if (rows.rows.length === 0) return [];
    const ids = [...new Set(rows.rows.flatMap((r) => [r.source_id, r.target_id]))];
    const keys = new Map((await trx.selectFrom('artifacts').select(['id', 'key']).where('id', 'in', ids).execute()).map((r) => [r.id, r.key]));
    const sorted = [...rows.rows].sort((a, b) => a.id.localeCompare(b.id));
    for (const r of sorted) {
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'link.deleted',
        entityType: 'link',
        entityId: r.id,
        before: { linkType: r.type_key, source: keys.get(r.source_id), target: keys.get(r.target_id), isSuspect: r.is_suspect },
        after: { deletedAt: now.toISOString(), becauseArtifactDeleted: artifact.key },
        reason,
      });
    }
    return sorted.map((r) => r.id);
  }
}
