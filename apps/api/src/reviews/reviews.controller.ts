import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CloseReviewPackageSchema, CreateReviewPackageSchema, RespondReviewSchema, type ReviewPackageView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { ReviewsService } from './reviews.service';

@Controller('api/v1/projects/:projectKey/review-packages')
export class ReviewsController {
  constructor(
    private readonly reviews: ReviewsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<ReviewPackageView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.reviews.list(ctx);
  }

  @Post()
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<ReviewPackageView> {
    const ctx = await this.access.require(projectKey, user, 'review.create');
    const p = await this.reviews.create({ ...ctx, actorId: user.id }, parseBody(CreateReviewPackageSchema, body));
    res.status(201);
    return p;
  }

  @Get(':id')
  async get(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<ReviewPackageView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.reviews.get(ctx, id);
  }

  @Post(':id/respond')
  async respond(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<ReviewPackageView> {
    const ctx = await this.access.require(projectKey, user, 'review.respond');
    return this.reviews.respond({ ...ctx, actorId: user.id }, id, parseBody(RespondReviewSchema, body));
  }

  @Post(':id/close')
  async close(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<ReviewPackageView> {
    const ctx = await this.access.require(projectKey, user, 'review.close');
    return this.reviews.close({ ...ctx, actorId: user.id }, id, parseBody(CloseReviewPackageSchema, body).reason);
  }
}
