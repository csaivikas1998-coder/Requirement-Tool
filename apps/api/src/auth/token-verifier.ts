import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import type { AppConfig } from '../config';

export interface VerifiedIdentity {
  /** Stable identity: issuer + subject. */
  subject: string;
  username: string;
  displayName: string | null;
  email: string | null;
}

export interface TokenVerifier {
  verify(token: string): Promise<VerifiedIdentity>;
}

export const TOKEN_VERIFIER = Symbol('TOKEN_VERIFIER');

function identityFrom(payload: JWTPayload, issuer: string): VerifiedIdentity {
  if (!payload.sub) throw new Error('token has no subject');
  const p = payload as JWTPayload & { preferred_username?: string; name?: string; email?: string };
  return {
    subject: `${issuer}|${payload.sub}`,
    username: p.preferred_username ?? p.email ?? payload.sub,
    displayName: p.name ?? null,
    email: p.email ?? null,
  };
}

/** Verifies OIDC access tokens (Keycloak by default) against the issuer's JWKS. */
export class OidcTokenVerifier implements TokenVerifier {
  constructor(
    private readonly issuer: string,
    private readonly audience: string | undefined,
    private readonly keys: JWTVerifyGetKey,
  ) {}

  static fromConfig(cfg: AppConfig): OidcTokenVerifier {
    const issuer = cfg.OIDC_ISSUER!;
    const jwks = cfg.OIDC_JWKS_URL ?? `${issuer.replace(/\/$/, '')}/protocol/openid-connect/certs`;
    return new OidcTokenVerifier(issuer, cfg.OIDC_AUDIENCE, createRemoteJWKSet(new URL(jwks)));
  }

  async verify(token: string): Promise<VerifiedIdentity> {
    const { payload } = await jwtVerify(token, this.keys, {
      issuer: this.issuer,
      audience: this.audience,
      algorithms: ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'PS256'],
    });
    return identityFrom(payload, this.issuer);
  }
}

export const DEV_ISSUER = 'rm-dev';

/** Development-only verifier: HS256 tokens minted by /api/v1/dev/login. Never enable in production. */
export class DevTokenVerifier implements TokenVerifier {
  private readonly key: Uint8Array;
  constructor(secret: string) {
    this.key = new TextEncoder().encode(secret);
  }

  async verify(token: string): Promise<VerifiedIdentity> {
    const { payload } = await jwtVerify(token, this.key, { issuer: DEV_ISSUER, algorithms: ['HS256'] });
    return identityFrom(payload, DEV_ISSUER);
  }

  async mint(username: string, displayName?: string): Promise<string> {
    return new SignJWT({ preferred_username: username, name: displayName ?? username })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(username)
      .setIssuer(DEV_ISSUER)
      .setIssuedAt()
      .setExpirationTime('12h')
      .sign(this.key);
  }
}
