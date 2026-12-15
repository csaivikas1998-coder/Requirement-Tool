import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  CreateApiTokenSchema,
  CreateExternalRefSchema,
  CreateWebhookSchema,
  DeleteExternalRefSchema,
  SetGitIntegrationSchema,
  UpdateWebhookSchema,
  type ApiTokenView,
  type CreatedApiTokenView,
  type CreatedWebhookView,
  type ExternalRefView,
  type GitIntegrationView,
  type GitPushResultView,
  type WebhookDeliveryView,
  type WebhookView,
} from '@rm/domain';
import { AccessService } from '../access/access.service';
import { Public, User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { requireIfMatch } from '../common/etag';
import { ApiTokensService } from './api-tokens.service';
import { WebhooksService } from './webhooks.service';
import { ExternalRefsService } from './external-refs.service';

const OptionalReason = z.object({ reason: z.string().trim().max(2000).optional() }).strict();

@Controller('api/v1/projects/:projectKey')
export class IntegrationsController {
  constructor(
    private readonly access: AccessService,
    private readonly tokens: ApiTokensService,
    private readonly webhooks: WebhooksService,
    private readonly refs: ExternalRefsService,
  ) {}

  // ------------------------------------------------------------------ API tokens

  @Get('api-tokens')
  async listTokens(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<ApiTokenView[]> {
    return this.tokens.list(await this.access.require(projectKey, user, 'integration.manage'));
  }

  @Post('api-tokens')
  async createToken(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<CreatedApiTokenView> {
    const ctx = await this.access.require(projectKey, user, 'integration.manage');
    const t = await this.tokens.create({ ...ctx, actorId: user.id }, parseBody(CreateApiTokenSchema, body));
    res.status(201);
    return t;
  }

  @Post('api-tokens/:id/revoke')
  @HttpCode(200)
  async revokeToken(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<ApiTokenView> {
    const ctx = await this.access.require(projectKey, user, 'integration.manage');
    return this.tokens.revoke({ ...ctx, actorId: user.id }, id, parseBody(OptionalReason, body).reason);
  }

  // ------------------------------------------------------------------ webhooks

  @Get('webhooks')
  async listHooks(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<WebhookView[]> {
    return this.webhooks.list(await this.access.require(projectKey, user, 'integration.manage'));
  }

  @Post('webhooks')
  async createHook(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<CreatedWebhookView> {
    const ctx = await this.access.require(projectKey, user, 'integration.manage');
    const w = await this.webhooks.create({ ...ctx, actorId: user.id }, parseBody(CreateWebhookSchema, body));
    res.status(201);
    return w;
  }

  @Patch('webhooks/:id')
  async updateHook(@Param('projectKey') projectKey: string, @Param('id') id: string, @Headers('if-match') ifMatch: string | undefined, @Body() body: unknown, @User() user: CurrentUser): Promise<WebhookView> {
    const ctx = await this.access.require(projectKey, user, 'integration.manage');
    return this.webhooks.update({ ...ctx, actorId: user.id }, id, requireIfMatch(ifMatch), parseBody(UpdateWebhookSchema, body));
  }

  @Delete('webhooks/:id')
  async removeHook(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'integration.manage');
    await this.webhooks.remove({ ...ctx, actorId: user.id }, id, parseBody(OptionalReason, body).reason);
    return { ok: true };
  }

  @Get('webhooks/:id/deliveries')
  async deliveries(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<WebhookDeliveryView[]> {
    return this.webhooks.deliveries(await this.access.require(projectKey, user, 'integration.manage'), id);
  }

  @Post('webhooks/:id/ping')
  @HttpCode(200)
  async ping(@Param('projectKey') projectKey: string, @Param('id') id: string, @User() user: CurrentUser): Promise<WebhookDeliveryView> {
    return this.webhooks.ping(await this.access.require(projectKey, user, 'integration.manage'), id);
  }

  // ------------------------------------------------------------------ Git

  @Get('git-integration')
  async git(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<GitIntegrationView | null> {
    return this.refs.git(await this.access.require(projectKey, user, 'integration.manage'));
  }

  @Put('git-integration')
  async setGit(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser): Promise<GitIntegrationView> {
    const ctx = await this.access.require(projectKey, user, 'integration.manage');
    return this.refs.setGit({ ...ctx, actorId: user.id }, parseBody(SetGitIntegrationSchema, body));
  }

  // ------------------------------------------------------------------ external references

  @Get('external-refs')
  async listRefs(@Param('projectKey') projectKey: string, @Query('artifact') artifact: string | undefined, @User() user: CurrentUser): Promise<ExternalRefView[]> {
    return this.refs.list(await this.access.require(projectKey, user, 'project.read'), artifact);
  }

  @Post('external-refs')
  async createRef(@Param('projectKey') projectKey: string, @Body() body: unknown, @User() user: CurrentUser, @Res({ passthrough: true }) res: Response): Promise<ExternalRefView> {
    const ctx = await this.access.require(projectKey, user, 'external_ref.create');
    const r = await this.refs.create({ ...ctx, actorId: user.id }, parseBody(CreateExternalRefSchema, body), ExternalRefsService.isTokenUser(user.subject));
    res.status(201);
    return r;
  }

  @Delete('external-refs/:id')
  async removeRef(@Param('projectKey') projectKey: string, @Param('id') id: string, @Body() body: unknown, @User() user: CurrentUser): Promise<{ ok: true }> {
    const ctx = await this.access.require(projectKey, user, 'external_ref.delete');
    await this.refs.remove({ ...ctx, actorId: user.id }, id, parseBody(DeleteExternalRefSchema, body).reason);
    return { ok: true };
  }
}

/** Inbound hooks from Git hosts. Public: authenticated by the shared secret instead of a bearer token. */
@Controller('api/v1/hooks')
export class GitHookController {
  constructor(private readonly refs: ExternalRefsService) {}

  @Public()
  @Post('git/:projectKey')
  @HttpCode(200)
  async push(@Param('projectKey') projectKey: string, @Req() req: Request & { rawBody?: Buffer }, @Body() body: unknown): Promise<GitPushResultView> {
    return this.refs.receive(projectKey, req.headers, req.rawBody, body);
  }
}
