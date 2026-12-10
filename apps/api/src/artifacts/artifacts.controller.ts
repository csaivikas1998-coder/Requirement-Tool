import { Body, Controller, HttpCode, Delete, Get, Headers, Param, ParseIntPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { BatchUpdateArtifactsSchema, CreateArtifactSchema, DeleteSchema, RenumberArtifactSchema, UpdateArtifactSchema, type ArtifactVersionView, type ArtifactView, type Page } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { requireIfMatch, setEtag } from '../common/etag';
import { ArtifactsService } from './artifacts.service';

const ListQuery = z.object({
  itemType: z.string().optional(),
  status: z.string().optional(),
  q: z.string().max(200).optional(),
  includeDeleted: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Stable URIs: /api/v1/projects/{project}/artifacts/{KEY} and .../versions/{n}.
 * There is deliberately no endpoint that edits or deletes a version.
 */
@Controller('api/v1/projects/:projectKey/artifacts')
export class ArtifactsController {
  constructor(
    private readonly artifacts: ArtifactsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@Param('projectKey') projectKey: string, @Query() query: unknown, @User() user: CurrentUser): Promise<Page<ArtifactView>> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.artifacts.list(ctx, parseBody(ListQuery, query));
  }

  /** IDs retired for good: items deleted after the project was published. Empty before publication. */
  @Get('retired')
  async retired(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<{ keys: string[] }> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return { keys: await this.artifacts.retiredKeys(ctx) };
  }

  @Post()
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<ArtifactView> {
    const ctx = await this.access.require(projectKey, user, 'artifact.create');
    const a = await this.artifacts.create({ ...ctx, actorId: user.id }, parseBody(CreateArtifactSchema, body));
    res.status(201);
    res.setHeader('Location', a.uri);
    setEtag(res, a.versionNumber);
    return a;
  }

  /** Apply several edits at once (grid fill and paste). All or nothing; If-Match per item in the body. */
  @Post('batch-update')
  @HttpCode(200)
  async batchUpdate(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser): Promise<{ updated: string[]; unchanged: string[] }> {
    const ctx = await this.access.require(projectKey, user, 'artifact.edit');
    return this.artifacts.batchUpdate({ ...ctx, actorId: user.id }, parseBody(BatchUpdateArtifactsSchema, body));
  }

  @Get(':key')
  async get(@Param('projectKey') projectKey: string, @Param('key') key: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<ArtifactView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const a = await this.artifacts.get(ctx, key);
    setEtag(res, a.versionNumber);
    return a;
  }

  @Patch(':key')
  async update(
    @Param('projectKey') projectKey: string,
    @Param('key') key: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ArtifactView> {
    const ctx = await this.access.require(projectKey, user, 'artifact.edit');
    const expected = requireIfMatch(ifMatch);
    const a = await this.artifacts.update({ ...ctx, actorId: user.id }, key, expected, parseBody(UpdateArtifactSchema, body));
    setEtag(res, a.versionNumber);
    return a;
  }

  /** Soft delete with a mandatory reason. */
  @Delete(':key')
  async remove(
    @Param('projectKey') projectKey: string,
    @Param('key') key: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
  ): Promise<ArtifactView> {
    const ctx = await this.access.require(projectKey, user, 'artifact.delete');
    const { reason } = parseBody(DeleteSchema, body);
    return this.artifacts.softDelete({ ...ctx, actorId: user.id }, key, reason, ifMatch ? requireIfMatch(ifMatch) : undefined);
  }

  /** Change an item's ID: admins only, and only before the project's first baseline. */
  @Post(':key/renumber')
  @HttpCode(200)
  async renumber(@Param('projectKey') projectKey: string, @Param('key') key: string, @Body() body: unknown, @User() user: CurrentUser): Promise<ArtifactView> {
    const ctx = await this.access.require(projectKey, user, 'artifact.renumber');
    const input = parseBody(RenumberArtifactSchema, body);
    return this.artifacts.renumber({ ...ctx, actorId: user.id }, key, input.newKey, input.reason);
  }

  @Get(':key/versions')
  async versions(@Param('projectKey') projectKey: string, @Param('key') key: string, @User() user: CurrentUser): Promise<ArtifactVersionView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.artifacts.versions(ctx, key);
  }

  @Get(':key/versions/:n')
  async version(
    @Param('projectKey') projectKey: string,
    @Param('key') key: string,
    @Param('n', ParseIntPipe) n: number,
    @User() user: CurrentUser,
  ): Promise<ArtifactVersionView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.artifacts.version(ctx, key, n);
  }
}
