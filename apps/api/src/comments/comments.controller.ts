import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CommentEntityTypeSchema, CreateCommentSchema, DeleteSchema, type CommentView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { badRequest, parseBody } from '../common/errors';
import { CommentsService } from './comments.service';

@Controller('api/v1/projects/:projectKey/comments')
export class CommentsController {
  constructor(
    private readonly comments: CommentsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(
    @Param('projectKey') projectKey: string,
    @Query('entityType') entityType: string,
    @Query('entityId') entityId: string,
    @User() user: CurrentUser,
  ): Promise<CommentView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const type = CommentEntityTypeSchema.safeParse(entityType);
    if (!type.success || !entityId) throw badRequest('entityType and entityId are required');
    return this.comments.list(ctx, type.data, entityId);
  }

  @Post()
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<CommentView> {
    const ctx = await this.access.require(projectKey, user, 'comment.create');
    const c = await this.comments.create({ ...ctx, actorId: user.id }, parseBody(CreateCommentSchema, body));
    res.status(201);
    return c;
  }

  @Post(':id/resolve')
  async resolve(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<CommentView> {
    const ctx = await this.access.require(projectKey, user, 'comment.resolve');
    return this.comments.resolve({ ...ctx, actorId: user.id }, id, true);
  }

  @Post(':id/reopen')
  async reopen(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<CommentView> {
    const ctx = await this.access.require(projectKey, user, 'comment.resolve');
    return this.comments.resolve({ ...ctx, actorId: user.id }, id, false);
  }

  @Delete(':id')
  async remove(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'comment.create');
    await this.comments.remove({ ...ctx, actorId: user.id }, id, parseBody(DeleteSchema, body).reason);
    return { ok: true };
  }
}
