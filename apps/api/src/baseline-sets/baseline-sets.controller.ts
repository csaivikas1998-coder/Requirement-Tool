import { Body, Controller, Get, Headers, Param, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CreateBaselineSetSchema, SignatureRequestSchema, UpdateBaselineSetSchema, type BaselineSetView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { requireIfMatch, setEtag } from '../common/etag';
import { BaselineSetsService } from './baseline-sets.service';

/** Baseline set membership is fixed at creation (Section 3.6): there is no add/remove-member endpoint. */
@Controller('api/v1/projects/:projectKey/baseline-sets')
export class BaselineSetsController {
  constructor(
    private readonly sets: BaselineSetsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<BaselineSetView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.sets.list(ctx);
  }

  @Post()
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<BaselineSetView> {
    const ctx = await this.access.require(projectKey, user, 'baseline_set.create');
    const s = await this.sets.create({ ...ctx, actorId: user.id }, parseBody(CreateBaselineSetSchema, body));
    res.status(201);
    setEtag(res, s.versionNumber);
    return s;
  }

  @Get(':id')
  async get(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<BaselineSetView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const s = await this.sets.get(ctx, id);
    setEtag(res, s.versionNumber);
    return s;
  }

  @Patch(':id')
  async update(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BaselineSetView> {
    const ctx = await this.access.require(projectKey, user, 'baseline_set.create');
    const s = await this.sets.update({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(UpdateBaselineSetSchema, body));
    setEtag(res, s.versionNumber);
    return s;
  }

  /** Electronic Signature on the whole configuration (Section 4.3). */
  @Post(':id/sign')
  async sign(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    await this.sets.sign({ ...ctx, actorId: user.id }, id, parseBody(SignatureRequestSchema, body));
    return { ok: true };
  }
}
