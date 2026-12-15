import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  CiInfoSchema,
  CloseTestRunSchema,
  CreateTestRunSchema,
  RecordResultsSchema,
  type ArtifactVerificationView,
  type JUnitImportView,
  type TestRunDetailView,
  type TestRunView,
} from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { fileBody } from '../common/app-setup';
import { TestRunsService } from './test-runs.service';

const JUnitQuery = z.object({
  run: z.string().max(40).optional(),
  name: z.string().max(200).optional(),
  close: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  provider: z.string().max(60).optional(),
  buildUrl: z.string().url().max(2000).optional(),
  buildId: z.string().max(200).optional(),
  commitSha: z.string().max(100).optional(),
  branch: z.string().max(300).optional(),
});

@Controller('api/v1/projects/:projectKey')
export class TestRunsController {
  constructor(
    private readonly runs: TestRunsService,
    private readonly access: AccessService,
  ) {}

  @Get('test-runs')
  async list(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<TestRunView[]> {
    return this.runs.list(await this.access.require(projectKey, user, 'project.read'));
  }

  @Post('test-runs')
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<TestRunDetailView> {
    const ctx = await this.access.require(projectKey, user, 'test_run.create');
    const run = await this.runs.create({ ...ctx, actorId: user.id }, parseBody(CreateTestRunSchema, body));
    res.status(201);
    return run;
  }

  /** `:id` is the run number (as shown, "Run 3") or its UUID. */
  @Get('test-runs/:id')
  async get(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<TestRunDetailView> {
    return this.runs.get(await this.access.require(projectKey, user, 'project.read'), id);
  }

  @Post('test-runs/:id/results')
  @HttpCode(200)
  async record(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<TestRunDetailView> {
    const ctx = await this.access.require(projectKey, user, 'test_run.record');
    return this.runs.record({ ...ctx, actorId: user.id }, id, parseBody(RecordResultsSchema, body));
  }

  @Post('test-runs/:id/close')
  @HttpCode(200)
  async close(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<TestRunDetailView> {
    const ctx = await this.access.require(projectKey, user, 'test_run.close');
    return this.runs.close({ ...ctx, actorId: user.id }, id, parseBody(CloseTestRunSchema, body).reason);
  }

  /**
   * CI upload: the body is a JUnit XML report. Without `run`, a new CI run is
   * created; `close=true` closes it afterwards. Build details go in the query.
   */
  @Post('test-runs/import/junit')
  @HttpCode(200)
  async junit(@Param('projectKey') projectKey: string, @Query() query: unknown, @Req() req: Request, @User() user: CurrentUser): Promise<JUnitImportView> {
    const ctx = await this.access.require(projectKey, user, 'test_run.record');
    const q = parseBody(JUnitQuery, query);
    if (!q.run) await this.access.require(projectKey, user, 'test_run.create');
    if (q.close) await this.access.require(projectKey, user, 'test_run.close');
    const ci = CiInfoSchema.parse({ provider: q.provider, buildUrl: q.buildUrl, buildId: q.buildId, commitSha: q.commitSha, branch: q.branch });
    const hasCi = Object.values(ci).some((v) => v !== undefined);
    return this.runs.importJUnit({ ...ctx, actorId: user.id }, fileBody(req).toString('utf8'), { runId: q.run, name: q.name, ci: hasCi ? ci : undefined, close: q.close });
  }

  @Get('artifacts/:key/verification')
  async verification(@Param('projectKey') projectKey: string, @Param('key') key: string, @User() user: CurrentUser): Promise<ArtifactVerificationView> {
    return this.runs.forArtifact(await this.access.require(projectKey, user, 'project.read'), key);
  }
}
