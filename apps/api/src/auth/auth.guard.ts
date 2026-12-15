import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { DATABASE, type Database } from '../db/database';
import { unauthorized } from '../common/errors';
import { TOKEN_VERIFIER, type TokenVerifier, type VerifiedIdentity } from './token-verifier';
import { API_TOKEN_PREFIX } from '@rm/domain';
import { ApiTokensService } from '../integrations/api-tokens.service';

export interface CurrentUser {
  id: string;
  subject: string;
  username: string;
  displayName: string | null;
  email: string | null;
}

const PUBLIC = 'rm:public';
export const Public = () => SetMetadata(PUBLIC, true);

export const User = createParamDecorator((_: unknown, ctx: ExecutionContext): CurrentUser => {
  const req = ctx.switchToHttp().getRequest<Request & { user?: CurrentUser }>();
  if (!req.user) throw unauthorized();
  return req.user;
});

/** Global guard: every route needs a valid bearer token unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly cache = new Map<string, { user: CurrentUser; at: number }>();

  constructor(
    private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(DATABASE) private readonly db: Database,
    private readonly apiTokens: ApiTokensService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<Request & { user?: CurrentUser }>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    // Phase 4: project API tokens (CI, scripts) act as their own service user.
    if (header.startsWith(`Bearer ${API_TOKEN_PREFIX}`)) {
      const user = await this.apiTokens.authenticate(header.slice(7));
      if (!user) throw unauthorized('invalid, expired or revoked API token');
      req.user = user;
      return true;
    }
    let identity: VerifiedIdentity;
    try {
      identity = await this.verifier.verify(header.slice(7));
    } catch {
      throw unauthorized('invalid or expired token');
    }
    req.user = await this.provision(identity);
    return true;
  }

  /** Just-in-time user provisioning from token claims. */
  private async provision(identity: VerifiedIdentity): Promise<CurrentUser> {
    const hit = this.cache.get(identity.subject);
    if (hit && Date.now() - hit.at < 60_000) return hit.user;
    const row = await this.db
      .insertInto('users')
      .values({ subject: identity.subject, username: identity.username, display_name: identity.displayName, email: identity.email })
      .onConflict((oc) =>
        oc.column('subject').doUpdateSet({
          username: identity.username,
          display_name: identity.displayName,
          email: identity.email,
          last_seen_at: new Date(),
        }),
      )
      .returning(['id', 'subject', 'username', 'display_name', 'email'])
      .executeTakeFirstOrThrow();
    const user: CurrentUser = { id: row.id, subject: row.subject, username: row.username, displayName: row.display_name, email: row.email };
    this.cache.set(identity.subject, { user, at: Date.now() });
    return user;
  }
}
