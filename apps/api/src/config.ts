import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.string().default('postgres://rm:rm@localhost:5432/rm_dev'),
  PORT: z.coerce.number().int().default(3000),
  /** oidc: verify Keycloak (or any OIDC provider) tokens. dev: accept HS256 tokens from /api/v1/dev/login. */
  AUTH_MODE: z.enum(['oidc', 'dev']).default('oidc'),
  OIDC_ISSUER: z.string().url().optional(),
  OIDC_AUDIENCE: z.string().optional(),
  /** Defaults to the issuer's standard Keycloak JWKS path. */
  OIDC_JWKS_URL: z.string().url().optional(),
  DEV_JWT_SECRET: z.string().min(16).default('dev-only-secret-change-me-please'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
});
export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cfg = EnvSchema.parse(env);
  if (cfg.AUTH_MODE === 'oidc' && !cfg.OIDC_ISSUER) {
    throw new Error('AUTH_MODE=oidc needs OIDC_ISSUER (for example http://localhost:8080/realms/rm)');
  }
  return cfg;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
