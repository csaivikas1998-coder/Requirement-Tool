import { Controller, Get, Param, Query } from '@nestjs/common';
import { SignableEntityTypeSchema, type SignatureView } from '@rm/domain';
import { AccessService } from '../access/access.service';
import { User, type CurrentUser } from '../auth/auth.guard';
import { badRequest } from '../common/errors';
import { SignaturesService } from './signatures.service';

@Controller('api/v1/projects/:projectKey/signatures')
export class SignaturesController {
  constructor(
    private readonly signatures: SignaturesService,
    private readonly access: AccessService,
  ) {}

  @Get()
  async forEntity(
    @Param('projectKey') projectKey: string,
    @Query('entityType') entityType: string,
    @Query('entityId') entityId: string,
    @User() user: CurrentUser,
  ): Promise<SignatureView[]> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const type = SignableEntityTypeSchema.safeParse(entityType);
    if (!type.success || !entityId) throw badRequest('entityType and entityId are required');
    return this.signatures.forEntity(ctx.projectId, type.data, entityId);
  }
}
