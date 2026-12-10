import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  AddNodeSchema,
  CreateDocumentSchema,
  DeleteSchema,
  MoveNodeSchema,
  RemoveNodeSchema,
  UpdateDocumentSchema,
  type DocumentTreeView,
  type DocumentView,
} from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { requireIfMatch, setEtag } from '../common/etag';
import { DocumentsService } from './documents.service';

/**
 * Both the document (LiveDoc) view and the grid view read GET .../tree and edit
 * through the same artifact and node endpoints, so they can never disagree.
 */
@Controller('api/v1/projects/:projectKey/documents')
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<DocumentView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    return this.documents.list(ctx);
  }

  @Post()
  async create(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<DocumentView> {
    const ctx = await this.access.require(projectKey, user, 'document.create');
    const d = await this.documents.create({ ...ctx, actorId: user.id }, parseBody(CreateDocumentSchema, body));
    res.status(201);
    setEtag(res, d.versionNumber);
    return d;
  }

  @Get(':id')
  async get(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<DocumentView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const d = await this.documents.get(ctx, id);
    setEtag(res, d.versionNumber);
    return d;
  }

  @Get(':id/tree')
  async tree(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<DocumentTreeView> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    // No ETag here: the tree also changes when an artifact in it is edited, which does not bump
    // the document version. Clients use document.versionNumber from the body for If-Match.
    res.setHeader('Cache-Control', 'no-store');
    return this.documents.tree(ctx, id);
  }

  @Patch(':id')
  async update(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DocumentView> {
    const ctx = await this.access.require(projectKey, user, 'document.edit');
    const d = await this.documents.update({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(UpdateDocumentSchema, body));
    setEtag(res, d.versionNumber);
    return d;
  }

  @Delete(':id')
  async remove(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
  ): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'document.delete');
    await this.documents.softDelete({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(DeleteSchema, body).reason);
    return { ok: true };
  }

  @Post(':id/nodes')
  async addNode(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ctx = await this.access.require(projectKey, user, 'document.edit');
    const r = await this.documents.addNode({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(AddNodeSchema, body));
    res.status(201);
    setEtag(res, r.documentVersion);
    return r;
  }

  @Post(':id/nodes/:nodeId/move')
  @HttpCode(200)
  async moveNode(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Param('nodeId') nodeId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ctx = await this.access.require(projectKey, user, 'document.edit');
    const r = await this.documents.moveNode({ ...ctx, actorId: user.id }, id, nodeId, requireIfMatch(ifMatch), parseBody(MoveNodeSchema, body).placement);
    setEtag(res, r.documentVersion);
    return r;
  }

  @Delete(':id/nodes/:nodeId')
  async removeNode(
    @Param('projectKey') projectKey: string,
    @Param('id') id: string,
    @Param('nodeId') nodeId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: unknown,
    @User() user: CurrentUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ctx = await this.access.require(projectKey, user, 'document.edit');
    const input = parseBody(RemoveNodeSchema, body);
    const r = await this.documents.removeNode({ ...ctx, actorId: user.id }, id, nodeId, requireIfMatch(ifMatch), input.reason, input.deleteArtifacts);
    setEtag(res, r.documentVersion);
    return r;
  }
}
