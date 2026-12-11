import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CreateSavedViewSchema, UpdateSavedViewSchema, validateQuery, type ArtifactView, type SavedViewView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { requireIfMatch, setEtag } from '../common/etag';
import { SavedViewsService } from './saved-views.service';

const ValidateQuerySchema = z.object({ query: z.string() }).strict();

@Controller('api/v1/projects/:projectKey/views')
export class SavedViewsController {
  constructor(
    private readonly views: SavedViewsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@Param('projectKey') projectKey: string, @Query('documentId') documentId: string | undefined, @User() user: CurrentUser): Promise<SavedViewView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.views.list({ ...ctx, actorId: user.id }, documentId === undefined ? undefined : documentId || null);
  }

  @Post('validate-query')
  validate(@Body() body: unknown): { ok: boolean; error?: string } {
    return validateQuery(parseBody(ValidateQuerySchema, body).query);
  }

  @Post()
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<SavedViewView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const v = await this.views.create({ ...ctx, actorId: user.id }, parseBody(CreateSavedViewSchema, body));
    res.status(201);
    setEtag(res, v.versionNumber);
    return v;
  }

  @Get(':id')
  async get(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<SavedViewView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const v = await this.views.get({ ...ctx, actorId: user.id }, id);
    setEtag(res, v.versionNumber);
    return v;
  }

  @Get(':id/results')
  async results(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<ArtifactView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const v = await this.views.get({ ...ctx, actorId: user.id }, id);
    return this.views.results(ctx, v.query);
  }

  @Patch(':id')
  async update(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SavedViewView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const v = await this.views.update({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(UpdateSavedViewSchema, body));
    setEtag(res, v.versionNumber);
    return v;
  }

  @Delete(':id')
  async remove(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    await this.views.remove({ ...ctx, actorId: user.id }, id);
    return { ok: true };
  }
}
