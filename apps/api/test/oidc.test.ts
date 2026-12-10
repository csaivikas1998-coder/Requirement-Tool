import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { OidcTokenVerifier } from '../src/auth/token-verifier';
import { createTestApp, type TestApp } from './helpers';

const ISSUER = 'http://keycloak.test/realms/rm';
let t: TestApp;
let sign: (claims: Record<string, unknown>, opts?: { issuer?: string; exp?: string }) => Promise<string>;

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  t = await createTestApp(new OidcTokenVerifier(ISSUER, 'rm-api', createLocalJWKSet({ keys: [jwk] })));
  sign = (claims, opts = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.issuer ?? ISSUER)
      .setAudience('rm-api')
      .setSubject('user-123')
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '5m')
      .sign(privateKey);
});
afterAll(() => t.close());

describe('OIDC (Keycloak) tokens', () => {
  it('accepts a valid token and provisions the user from its claims', async () => {
    const token = await sign({ preferred_username: 'alice', name: 'Alice A', email: 'alice@example.test' });
    const me = await t.http.get('/api/v1/me').set('Authorization', `Bearer ${token}`).expect(200);
    if (me.body.username !== 'alice' || me.body.displayName !== 'Alice A') throw new Error('claims not mapped');
  });

  it('rejects tokens from another issuer, expired tokens and dev tokens', async () => {
    await t.http.get('/api/v1/me').set('Authorization', `Bearer ${await sign({}, { issuer: 'http://evil.test' })}`).expect(401);
    await t.http.get('/api/v1/me').set('Authorization', `Bearer ${await sign({}, { exp: '-1m' })}`).expect(401);
    await t.http.get('/api/v1/me').set('Authorization', `Bearer ${await t.token('mallory')}`).expect(401);
  });

  it('does not expose the dev login when OIDC is used', async () => {
    await t.http.post('/api/v1/dev/login').send({ username: 'mallory' }).expect(404);
  });
});
