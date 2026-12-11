import { Body, Controller, Get, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import type { UserView } from '@rm/domain';
import { APP_CONFIG, type AppConfig } from '../config';
import { notFound, parseBody } from '../common/errors';
import { Public, User, type CurrentUser } from './auth.guard';
import { ReauthService } from './reauth.service';
import { DevTokenVerifier, TOKEN_VERIFIER, type TokenVerifier } from './token-verifier';

const DevLoginSchema = z
  .object({ username: z.string().regex(/^[a-z][a-z0-9._-]{1,39}$/), displayName: z.string().max(120).optional() })
  .strict();

@Controller('api/v1')
export class AuthController {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    private readonly reauth: ReauthService,
  ) {}

  @Public()
  @Get('auth/config')
  authConfig(): { mode: string; issuer: string | null; clientId: string } {
    return { mode: this.cfg.AUTH_MODE, issuer: this.cfg.OIDC_ISSUER ?? null, clientId: 'rm-web' };
  }

  @Get('me')
  me(@User() user: CurrentUser): UserView {
    return { id: user.id, username: user.username, displayName: user.displayName, email: user.email };
  }

  /**
   * Section 4.3's re-authentication / signed token challenge: the caller's bearer
   * token has just been verified fresh by the AuthGuard, which is itself the
   * challenge; this mints a short-lived, single-use token to present immediately
   * to a sign endpoint (artifact transition, baseline, baseline set, review).
   */
  @Post('auth/reauth')
  async requestReauth(@User() user: CurrentUser): Promise<{ token: string; expiresAt: string }> {
    return this.reauth.issue(user.id);
  }

  /** Only exists when AUTH_MODE=dev. Issues a token for any username: never enable in production. */
  @Public()
  @Post('dev/login')
  async devLogin(@Body() body: unknown): Promise<{ token: string }> {
    if (this.cfg.AUTH_MODE !== 'dev' || !(this.verifier instanceof DevTokenVerifier)) throw notFound('route');
    const input = parseBody(DevLoginSchema, body);
    return { token: await this.verifier.mint(input.username, input.displayName) };
  }
}
