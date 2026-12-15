import { Controller, Get, Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from './config';
import { DATABASE, createDatabase, type Database } from './db/database';
import { AuthGuard, Public } from './auth/auth.guard';
import { AuthController } from './auth/auth.controller';
import { DevTokenVerifier, OidcTokenVerifier, TOKEN_VERIFIER, type TokenVerifier } from './auth/token-verifier';
import { ErrorFilter } from './common/errors';
import { AuditService } from './audit/audit.service';
import { AuditController } from './audit/audit.controller';
import { AccessService } from './access/access.service';
import { ItemTypesService } from './item-types/item-types.service';
import { ItemTypesController } from './item-types/item-types.controller';
import { ProjectsService } from './projects/projects.service';
import { ProjectsController } from './projects/projects.controller';
import { ArtifactsService } from './artifacts/artifacts.service';
import { ArtifactsController } from './artifacts/artifacts.controller';
import { DocumentsService } from './documents/documents.service';
import { DocumentsController } from './documents/documents.controller';
import { LinkTypesService } from './links/link-types.service';
import { LinksService } from './links/links.service';
import { TraceabilityService } from './links/traceability.service';
import { LinksController } from './links/links.controller';
import { BaselinesService } from './baselines/baselines.service';
import { BaselinesController } from './baselines/baselines.controller';
import { ReauthService } from './auth/reauth.service';
import { SignaturesService } from './signatures/signatures.service';
import { SignaturesController } from './signatures/signatures.controller';
import { CommentsService } from './comments/comments.service';
import { CommentsController } from './comments/comments.controller';
import { BaselineSetsService } from './baseline-sets/baseline-sets.service';
import { BaselineSetsController } from './baseline-sets/baseline-sets.controller';
import { ReviewsService } from './reviews/reviews.service';
import { ReviewsController } from './reviews/reviews.controller';
import { EvidenceService } from './evidence/evidence.service';
import { EvidenceController } from './evidence/evidence.controller';
import { SavedViewsService } from './saved-views/saved-views.service';
import { SavedViewsController } from './saved-views/saved-views.controller';
import { TestRunsService } from './verification/test-runs.service';
import { TestRunsController } from './verification/test-runs.controller';
import { ApiTokensService } from './integrations/api-tokens.service';
import { WebhooksService } from './integrations/webhooks.service';
import { ExternalRefsService } from './integrations/external-refs.service';
import { GitHookController, IntegrationsController } from './integrations/integrations.controller';
import { OslcController } from './integrations/oslc.controller';
import { VariantsService } from './variants/variants.service';
import { BranchesService } from './variants/branches.service';
import { VariantsController } from './variants/variants.controller';
import { ImportEngine } from './interchange/import-engine';
import { InterchangeService } from './interchange/interchange.service';
import { InterchangeController } from './interchange/interchange.controller';

@Controller('api')
class HealthController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Public()
  @Get('health')
  async health(): Promise<{ ok: boolean }> {
    await sql`SELECT 1`.execute(this.db);
    return { ok: true };
  }
}

class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: Database) {}
  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}

export interface AppModuleOptions {
  config: AppConfig;
  /** Override token verification (tests use a local JWKS). */
  verifier?: TokenVerifier;
}

@Module({})
export class AppModule {
  static forRoot(opts: AppModuleOptions): DynamicModule {
    const verifier =
      opts.verifier ?? (opts.config.AUTH_MODE === 'dev' ? new DevTokenVerifier(opts.config.DEV_JWT_SECRET) : OidcTokenVerifier.fromConfig(opts.config));
    return {
      module: AppModule,
      controllers: [
        HealthController,
        AuthController,
        ProjectsController,
        ItemTypesController,
        ArtifactsController,
        DocumentsController,
        AuditController,
        LinksController,
        BaselinesController,
        SignaturesController,
        CommentsController,
        BaselineSetsController,
        ReviewsController,
        EvidenceController,
        SavedViewsController,
        TestRunsController,
        IntegrationsController,
        GitHookController,
        VariantsController,
        InterchangeController,
        OslcController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: opts.config },
        { provide: DATABASE, useFactory: () => createDatabase(opts.config.DATABASE_URL) },
        { provide: TOKEN_VERIFIER, useValue: verifier },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
        DatabaseLifecycle,
        AuditService,
        AccessService,
        ItemTypesService,
        ProjectsService,
        ReauthService,
        SignaturesService,
        ArtifactsService,
        DocumentsService,
        LinkTypesService,
        LinksService,
        TraceabilityService,
        BaselinesService,
        CommentsService,
        BaselineSetsService,
        ReviewsService,
        EvidenceService,
        SavedViewsService,
        TestRunsService,
        ApiTokensService,
        WebhooksService,
        ExternalRefsService,
        VariantsService,
        BranchesService,
        ImportEngine,
        InterchangeService,
      ],
    };
  }
}
