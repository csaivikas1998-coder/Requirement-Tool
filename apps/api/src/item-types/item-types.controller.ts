import { Body, Controller, Get, Headers, Param, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CreateItemTypeSchema, UpdateItemTypeSchema, type ItemTypeView } from '@rm/domain';
import { DATABASE, type Database } from '../db/database';
import { Inject } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { requireIfMatch, setEtag } from '../common/etag';
import { ItemTypesService } from './item-types.service';

@Controller('api/v1/projects/:projectKey/item-types')
export class ItemTypesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly itemTypes: ItemTypesService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<ItemTypeView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const next = await this.itemTypes.nextKeys(ctx.projectId);
    return (await this.itemTypes.list(ctx.projectId)).map((t) => ({ ...ItemTypesService.toView(t), nextKey: next.get(t.prefix) }));
  }

  @Get(':key')
  async get(@Param('projectKey') projectKey: string, @Param('key') key: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<ItemTypeView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const t = await this.itemTypes.getByKey(ctx.projectId, key);
    setEtag(res, t.schemaVersion);
    return ItemTypesService.toView(t);
  }

  @Post()
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<ItemTypeView> {
    const ctx = await this.access.require(projectKey, user, 'project.manage');
    const input = parseBody(CreateItemTypeSchema, body);
    const t = await this.db.transaction().execute((trx) => this.itemTypes.create(trx, ctx.projectId, user.id, input));
    res.status(201);
    setEtag(res, t.schemaVersion);
    return ItemTypesService.toView(t);
  }

  @Patch(':key')
  async update(
    @Param('projectKey') projectKey: string,
    @Param('key') key: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ItemTypeView> {
    const ctx = await this.access.require(projectKey, user, 'project.manage');
    const expected = requireIfMatch(ifMatch);
    const input = parseBody(UpdateItemTypeSchema, body);
    const t = await this.itemTypes.update(ctx.projectId, user.id, key, expected, input.definition, input.reason);
    setEtag(res, t.schemaVersion);
    return ItemTypesService.toView(t);
  }
}
