import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CreateProjectSchema, ReasonSchema, SetMemberSchema, UpdateProjectSchema, type MemberView, type ProjectView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { requireIfMatch, setEtag } from '../common/etag';
import { ProjectsService } from './projects.service';

const RemoveMemberSchema = z.object({ reason: ReasonSchema.optional() }).strict();

@Controller('api/v1/projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  list(@User() user: CurrentUser): Promise<ProjectView[]> {
    return this.projects.listForUser(user);
  }

  @Post()
  async create(@Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<ProjectView> {
    const p = await this.projects.create(user, parseBody(CreateProjectSchema, body));
    res.status(201);
    setEtag(res, p.versionNumber);
    return p;
  }

  @Get(':projectKey')
  async get(@Param('projectKey') projectKey: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<ProjectView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const p = await this.projects.getById(ctx.projectId, user);
    setEtag(res, p.versionNumber);
    return p;
  }

  @Patch(':projectKey')
  async update(
    @Param('projectKey') projectKey: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProjectView> {
    const ctx = await this.access.require(projectKey, user, 'project.manage');
    const p = await this.projects.update(ctx.projectId, user, requireIfMatch(ifMatch), parseBody(UpdateProjectSchema, body));
    setEtag(res, p.versionNumber);
    return p;
  }

  @Get(':projectKey/members')
  async members(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<MemberView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.projects.members(ctx.projectId);
  }

  @Put(':projectKey/members/:username')
  async setMember(
    @Param('projectKey') projectKey: string,
    @Param('username') username: string,
    @Body() body: unknown,
    @User() user: CurrentUser,
  ): Promise<MemberView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.manage');
    const input = parseBody(SetMemberSchema, body);
    return this.projects.setMember(ctx.projectId, user, username, input.role, input.reason);
  }

  @Delete(':projectKey/members/:username')
  async removeMember(
    @Param('projectKey') projectKey: string,
    @Param('username') username: string,
    @Body() body: unknown,
    @User() user: CurrentUser,
  ): Promise<MemberView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.manage');
    return this.projects.removeMember(ctx.projectId, user, username, parseBody(RemoveMemberSchema, body).reason);
  }
}
