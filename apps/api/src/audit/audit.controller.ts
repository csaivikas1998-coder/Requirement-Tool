import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AuditEventView, AuditVerifyView, Page } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { parseBody } from '../common/errors';
import { AuditService } from './audit.service';

const ListQuery = z.object({
  entityType: z.string().optional(),
  entityId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Read-only by design: the audit log has no write, update or delete endpoints. */
@Controller('api/v1/projects/:projectKey/audit')
export class AuditController {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async list(@Param('projectKey') projectKey: string, @Query() query: unknown, @User() user: CurrentUser): Promise<Page<AuditEventView>> {
    const ctx = await this.access.require(projectKey, user, 'audit.read');
    return this.audit.list(ctx.projectId, parseBody(ListQuery, query));
  }

  @Get('verify')
  async verify(@Param('projectKey') projectKey: string, @User() user: CurrentUser): Promise<AuditVerifyView> {
    const ctx = await this.access.require(projectKey, user, 'audit.verify');
    return this.audit.verify(ctx.projectId);
  }
}
