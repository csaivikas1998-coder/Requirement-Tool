import { Inject, Injectable } from '@nestjs/common';
import { urlInFolder, type CreateEvidenceLinkInput, type EvidenceEntityType, type EvidenceLinkView, type ProjectEvidenceConnectorView, type SetEvidenceConnectorInput } from '@rm/domain';
import { DATABASE, type Database } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { notFound } from '../common/errors';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

@Injectable()
export class EvidenceService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async connector(projectId: string): Promise<ProjectEvidenceConnectorView | null> {
    const r = await this.db.selectFrom('project_evidence_connectors').selectAll().where('project_id', '=', projectId).executeTakeFirst();
    if (!r) return null;
    return { provider: r.provider as 'google_drive' | 'sharepoint', folderUrl: r.folder_url, displayName: r.display_name, updatedAt: r.updated_at.toISOString() };
  }

  async setConnector(ctx: ActorCtx, input: SetEvidenceConnectorInput): Promise<ProjectEvidenceConnectorView> {
    await this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('project_evidence_connectors').selectAll().where('project_id', '=', ctx.projectId).executeTakeFirst();
      await trx
        .insertInto('project_evidence_connectors')
        .values({ project_id: ctx.projectId, provider: input.provider, folder_url: input.folderUrl, display_name: input.displayName ?? null, updated_by: ctx.actorId })
        .onConflict((oc) => oc.column('project_id').doUpdateSet({ provider: input.provider, folder_url: input.folderUrl, display_name: input.displayName ?? null, updated_by: ctx.actorId, updated_at: new Date() }))
        .execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'evidence_connector.set',
        entityType: 'evidence_connector',
        entityId: ctx.projectId,
        before: before ? { provider: before.provider, folderUrl: before.folder_url } : null,
        after: { provider: input.provider, folderUrl: input.folderUrl },
      });
    });
    return (await this.connector(ctx.projectId))!;
  }

  private async view(projectId: string, r: { id: string; entity_type: string; entity_id: string; url: string; label: string | null; doc_type: string | null; created_at: Date; created_by: string; username: string }): Promise<EvidenceLinkView> {
    const connector = await this.connector(projectId);
    return {
      id: r.id,
      entityType: r.entity_type as EvidenceEntityType,
      entityId: r.entity_id,
      url: r.url,
      label: r.label,
      docType: r.doc_type,
      inConfiguredFolder: urlInFolder(r.url, connector?.folderUrl),
      createdAt: r.created_at.toISOString(),
      createdBy: { id: r.created_by, username: r.username },
    };
  }

  private baseQuery() {
    return this.db.selectFrom('evidence_links as e').innerJoin('users as u', 'u.id', 'e.created_by').selectAll('e').select('u.username').where('e.deleted_at', 'is', null);
  }

  async list(ctx: ProjectContext, entityType: EvidenceEntityType, entityId: string): Promise<EvidenceLinkView[]> {
    const rows = await this.baseQuery()
      .where('e.project_id', '=', ctx.projectId)
      .where('e.entity_type', '=', entityType)
      .where('e.entity_id', '=', entityId)
      .orderBy('e.created_at')
      .execute();
    return Promise.all(rows.map((r) => this.view(ctx.projectId, r)));
  }

  async create(ctx: ActorCtx, input: CreateEvidenceLinkInput): Promise<EvidenceLinkView> {
    const id = await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('evidence_links')
        .values({
          project_id: ctx.projectId,
          entity_type: input.entityType,
          entity_id: input.entityId,
          url: input.url,
          label: input.label ?? null,
          doc_type: input.docType ?? null,
          created_by: ctx.actorId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'evidence.created',
        entityType: 'evidence_link',
        entityId: row.id,
        after: { entityType: input.entityType, entityId: input.entityId, url: input.url, label: input.label ?? null, docType: input.docType ?? null },
      });
      return row.id;
    });
    const r = await this.baseQuery().where('e.id', '=', id).executeTakeFirstOrThrow();
    return this.view(ctx.projectId, r);
  }

  async remove(ctx: ActorCtx, id: string, reason: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('evidence_links').selectAll().where('id', '=', id).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).forUpdate().executeTakeFirst();
      if (!r) throw notFound(`evidence link ${id}`);
      await trx.updateTable('evidence_links').set({ deleted_at: new Date(), deleted_by: ctx.actorId }).where('id', '=', id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'evidence.deleted',
        entityType: 'evidence_link',
        entityId: id,
        before: { url: r.url },
        reason,
      });
    });
  }
}
