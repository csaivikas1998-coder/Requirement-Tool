import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CreateBaselineSchema, SignatureRequestSchema, type BaselineTreeView, type BaselineVerifyView, type BaselineView, type DocumentDiffView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { BaselinesService } from './baselines.service';

const DiffQuery = z.object({
  from: z.string().min(1),
  to: z.string().min(1).default('live'),
});

/** Baselines are immutable: there is deliberately no endpoint that edits or deletes one. */
@Controller('api/v1/projects/:projectKey')
export class BaselinesController {
  constructor(
    private readonly baselines: BaselinesService,
    private readonly access: AccessService,
  ) {}

  @Get('baselines')
  async listAll(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<BaselineView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.baselines.list(ctx);
  }

  @Get('documents/:id/baselines')
  async list(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<BaselineView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.baselines.list(ctx, id);
  }

  @Post('documents/:id/baselines')
  async create(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<BaselineView> {
    const ctx = await this.access.require(projectKey, user, 'baseline.create');
    const b = await this.baselines.create({ ...ctx, actorId: user.id }, id, parseBody(CreateBaselineSchema, body));
    res.status(201);
    return b;
  }

  @Get('documents/:id/diff')
  async diff(@Param('projectKey') projectKey: string, @Param('id') id: string, @Query() query: unknown, @User() user: CurrentUser): Promise<DocumentDiffView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const q = parseBody(DiffQuery, query);
    return this.baselines.diff(ctx, id, q.from, q.to);
  }

  @Get('baselines/:id')
  async get(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<BaselineView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.baselines.get(ctx, id);
  }

  @Get('baselines/:id/tree')
  async tree(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<BaselineTreeView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.baselines.tree(ctx, id);
  }

  @Get('baselines/:id/verify')
  async verify(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<BaselineVerifyView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.baselines.verify(ctx, id);
  }

  /** Electronic Signature on the baseline as a whole (Section 4.3), e.g. "Approved" sign-off. */
  @Post('baselines/:id/sign')
  async sign(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    await this.baselines.sign({ ...ctx, actorId: user.id }, id, parseBody(SignatureRequestSchema, body));
    return { ok: true };
  }
}
