import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  BranchDocumentSchema,
  CreateFeatureSchema,
  CreateVariantSchema,
  DeleteSchema,
  SyncBranchSchema,
  UpdateFeatureSchema,
  UpdateVariantSchema,
  type BranchStatusView,
  type DocumentTreeView,
  type DocumentView,
  type FeatureView,
  type VariantView,
} from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { badRequest, parseBody } from '../common/errors';
import { requireIfMatch, setEtag } from '../common/etag';
import { VariantsService } from './variants.service';
import { BranchesService } from './branches.service';

@Controller('api/v1/projects/:projectKey')
export class VariantsController {
  constructor(
    private readonly variants: VariantsService,
    private readonly branches: BranchesService,
    private readonly access: AccessService,
  ) {}

  // ------------------------------------------------------------------ feature model

  @Get('features')
  async features(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<FeatureView[]> {
    return this.variants.features(await this.access.require(projectKey, user, 'project.read'));
  }

  @Post('features')
  async createFeature(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<FeatureView> {
    const ctx = await this.access.require(projectKey, user, 'variant.manage');
    const f = await this.variants.createFeature({ ...ctx, actorId: user.id }, parseBody(CreateFeatureSchema, body));
    res.status(201);
    setEtag(res, f.versionNumber);
    return f;
  }

  @Patch('features/:key')
  async updateFeature(
    @Param('projectKey') projectKey: string,
    @Param('key') key: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FeatureView> {
    const ctx = await this.access.require(projectKey, user, 'variant.manage');
    const f = await this.variants.updateFeature({ ...ctx, actorId: user.id }, key, requireIfMatch(ifMatch), parseBody(UpdateFeatureSchema, body));
    setEtag(res, f.versionNumber);
    return f;
  }

  // ------------------------------------------------------------------ variants

  @Get('variants')
  async list(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<VariantView[]> {
    return this.variants.list(await this.access.require(projectKey, user, 'project.read'));
  }

  @Get('variants/:id')
  async get(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<VariantView> {
    const v = await this.variants.get(await this.access.require(projectKey, user, 'project.read'), id);
    setEtag(res, v.versionNumber);
    return v;
  }

  @Post('variants')
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<VariantView> {
    const ctx = await this.access.require(projectKey, user, 'variant.manage');
    const v = await this.variants.create({ ...ctx, actorId: user.id }, parseBody(CreateVariantSchema, body));
    res.status(201);
    setEtag(res, v.versionNumber);
    return v;
  }

  @Patch('variants/:id')
  async update(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VariantView> {
    const ctx = await this.access.require(projectKey, user, 'variant.manage');
    const v = await this.variants.update({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(UpdateVariantSchema, body));
    setEtag(res, v.versionNumber);
    return v;
  }

  @Delete('variants/:id')
  async remove(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'variant.manage');
    await this.variants.remove({ ...ctx, actorId: user.id }, id, parseBody(DeleteSchema, body).reason);
    return { ok: true };
  }

  /** The document as one variant sees it: rows whose applicability holds, renumbered. */
  @Get('documents/:id/variant-tree')
  async variantTree(@Param('projectKey') projectKey: string, @Param('id') id: string, @Query('variant') variant: string | undefined, @User() user: CurrentUser): Promise<DocumentTreeView & { variant: VariantView; excluded: number }> {
    if (!variant) throw badRequest('give ?variant=<variant id>');
    return this.variants.filteredTree(await this.access.require(projectKey, user, 'project.read'), id, variant);
  }

  // ------------------------------------------------------------------ branching

  @Post('documents/:id/branch')
  async branch(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<DocumentView & { copied: number }> {
    const ctx = await this.access.require(projectKey, user, 'document.branch');
    const d = await this.branches.branch({ ...ctx, actorId: user.id }, id, parseBody(BranchDocumentSchema, body));
    res.status(201);
    setEtag(res, d.versionNumber);
    return d;
  }

  @Get('documents/:id/branch-status')
  async branchStatus(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<BranchStatusView> {
    return this.branches.status(await this.access.require(projectKey, user, 'project.read'), id);
  }

  @Post('documents/:id/branch-sync')
  async branchSync(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser) {
    const ctx = await this.access.require(projectKey, user, 'document.branch');
    return this.branches.sync({ ...ctx, actorId: user.id }, id, parseBody(SyncBranchSchema, body));
  }
}
