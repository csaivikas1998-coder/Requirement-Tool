import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  ClearSuspectSchema,
  CoverageQuerySchema,
  CreateLinkSchema,
  CreateLinkTypeSchema,
  DeleteSchema,
  ImpactQuerySchema,
  MatrixQuerySchema,
  UpdateLinkTypeSchema,
  type ArtifactLinksView,
  type CoverageView,
  type ImpactView,
  type LinkTypeView,
  type LinkView,
  type MatrixView,
} from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { requireIfMatch, setEtag } from '../common/etag';
import { DATABASE, type Database } from '../db/database';
import { Inject } from '@nestjs/common';
import { LinkTypesService } from './link-types.service';
import { LinksService } from './links.service';
import { TraceabilityService } from './traceability.service';

const ListLinksQuery = z.object({
  artifact: z.string().max(40).optional(),
  type: z.string().max(40).optional(),
  suspect: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  includeDeleted: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

@Controller('api/v1/projects/:projectKey')
export class LinksController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessService,
    private readonly linkTypes: LinkTypesService,
    private readonly links: LinksService,
    private readonly trace: TraceabilityService,
  ) {}

  // ------------------------------------------------------------------ link types

  @Get('link-types')
  async listTypes(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<LinkTypeView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.linkTypes.list(ctx.projectId);
  }

  @Post('link-types')
  async createType(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<LinkTypeView> {
    const ctx = await this.access.require(projectKey, user, 'project.manage');
    const input = parseBody(CreateLinkTypeSchema, body);
    const t = await this.db.transaction().execute((trx) => this.linkTypes.create(trx, ctx.projectId, user.id, input));
    res.status(201);
    setEtag(res, t.versionNumber);
    return t;
  }

  @Patch('link-types/:key')
  async updateType(
    @Param('projectKey') projectKey: string,
    @Param('key') key: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LinkTypeView> {
    const ctx = await this.access.require(projectKey, user, 'project.manage');
    const t = await this.linkTypes.update(ctx.projectId, user.id, key, requireIfMatch(ifMatch), parseBody(UpdateLinkTypeSchema, body));
    setEtag(res, t.versionNumber);
    return t;
  }

  // ------------------------------------------------------------------ links

  @Get('links')
  async list(@Param('projectKey') projectKey: string, @Query() query: unknown, @User() user: CurrentUser): Promise<LinkView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const q = parseBody(ListLinksQuery, query);
    return this.links.list(ctx, { artifactKey: q.artifact, linkType: q.type, suspect: q.suspect, includeDeleted: q.includeDeleted });
  }

  @Post('links')
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<LinkView> {
    const ctx = await this.access.require(projectKey, user, 'link.create');
    const l = await this.links.create({ ...ctx, actorId: user.id }, parseBody(CreateLinkSchema, body));
    res.status(201);
    setEtag(res, l.versionNumber);
    return l;
  }

  @Get('links/:id')
  async get(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<LinkView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const l = await this.links.get(ctx, id);
    setEtag(res, l.versionNumber);
    return l;
  }

  @Delete('links/:id')
  async remove(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
  ): Promise<LinkView> {
    const ctx = await this.access.require(projectKey, user, 'link.delete');
    return this.links.remove({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(DeleteSchema, body).reason);
  }

  @Post('links/:id/clear-suspect')
  @HttpCode(200)
  async clearSuspect(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LinkView> {
    const ctx = await this.access.require(projectKey, user, 'link.clear_suspect');
    const l = await this.links.clearSuspect({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(ClearSuspectSchema, body).rationale);
    setEtag(res, l.versionNumber);
    return l;
  }

  @Get('artifacts/:key/links')
  async artifactLinks(@Param('projectKey') projectKey: string, @Param('key') key: string, @User() user: CurrentUser): Promise<ArtifactLinksView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.links.forArtifact(ctx, key);
  }

  // ------------------------------------------------------------------ analysis

  @Get('artifacts/:key/impact')
  async impact(@Param('projectKey') projectKey: string, @Param('key') key: string, @Query() query: unknown, @User() user: CurrentUser): Promise<ImpactView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.trace.impact(ctx, key, parseBody(ImpactQuerySchema, query));
  }

  @Get('traceability/coverage')
  async coverage(@Param('projectKey') projectKey: string, @Query() query: unknown, @User() user: CurrentUser): Promise<CoverageView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.trace.coverage(ctx, parseBody(CoverageQuerySchema, query));
  }

  @Get('traceability/matrix')
  async matrix(@Param('projectKey') projectKey: string, @Query() query: unknown, @User() user: CurrentUser): Promise<MatrixView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.trace.matrix(ctx, parseBody(MatrixQuerySchema, query));
  }
}
