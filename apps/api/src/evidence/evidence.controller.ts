import { Body, Controller, Delete, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CreateEvidenceLinkSchema, DeleteSchema, EvidenceEntityTypeSchema, SetEvidenceConnectorSchema, type EvidenceLinkView, type ProjectEvidenceConnectorView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { badRequest, parseBody } from '../common/errors';
import { EvidenceService } from './evidence.service';

@Controller('api/v1/projects/:projectKey')
export class EvidenceController {
  constructor(
    private readonly evidence: EvidenceService,
    private readonly access: AccessService,
  ) {}

  @Get('evidence')
  async list(
    @Param('projectKey') projectKey: string,
    @Query('entityType') entityType: string,
    @Query('entityId') entityId: string,
    @User() user: CurrentUser,
  ): Promise<EvidenceLinkView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const type = EvidenceEntityTypeSchema.safeParse(entityType);
    if (!type.success || !entityId) throw badRequest('entityType and entityId are required');
    return this.evidence.list(ctx, type.data, entityId);
  }

  @Post('evidence')
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<EvidenceLinkView> {
    const ctx = await this.access.require(projectKey, user, 'evidence.create');
    const e = await this.evidence.create({ ...ctx, actorId: user.id }, parseBody(CreateEvidenceLinkSchema, body));
    res.status(201);
    return e;
  }

  @Delete('evidence/:id')
  async remove(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'evidence.delete');
    await this.evidence.remove({ ...ctx, actorId: user.id }, id, parseBody(DeleteSchema, body).reason);
    return { ok: true };
  }

  /** A lightweight integration point, not a file browser: a configured folder a link can be checked against. */
  @Get('evidence-connector')
  async getConnector(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<ProjectEvidenceConnectorView | null> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.evidence.connector(ctx.projectId);
  }

  @Put('evidence-connector')
  async setConnector(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser): Promise<ProjectEvidenceConnectorView> {
    const ctx = await this.access.require(projectKey, user, 'project.manage');
    return this.evidence.setConnector({ ...ctx, actorId: user.id }, parseBody(SetEvidenceConnectorSchema, body));
  }
}
