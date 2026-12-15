import { z } from 'zod';
import { ArtifactKeySchema, ReasonSchema } from './api';

/** Phase 4 integrations: API tokens, outgoing webhooks, Git hooks, external references. */

/** Every API token starts with this, so the API can tell it from an OIDC/dev JWT. */
export const API_TOKEN_PREFIX = 'rmpat_';

export const API_TOKEN_ROLES = ['author', 'reviewer', 'viewer'] as const;

export const CreateApiTokenSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    role: z.enum(API_TOKEN_ROLES).default('author'),
    /** Days until it stops working. Omit for no expiry. */
    expiresInDays: z.number().int().min(1).max(3650).optional(),
  })
  .strict();
export type CreateApiTokenInput = z.input<typeof CreateApiTokenSchema>;

export interface ApiTokenView {
  id: string;
  name: string;
  role: (typeof API_TOKEN_ROLES)[number];
  /** The first characters, to recognise it. The full secret is only shown once. */
  tokenPrefix: string;
  username: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  createdBy: { id: string; username: string };
  revokedAt: string | null;
}

export interface CreatedApiTokenView extends ApiTokenView {
  /** Shown once. Only its SHA-256 hash is stored. */
  token: string;
}

/** Audit actions are `area.verb`. A pattern is an exact action, `area.*`, or `*`. */
export const WebhookEventPatternSchema = z.string().regex(/^(\*|[a-z_]+\.(\*|[a-z_]+))$/, 'events look like artifact.updated, artifact.* or *');

export const CreateWebhookSchema = z
  .object({
    url: z.string().url().max(2000).refine((u) => /^https?:\/\//.test(u), 'webhook URLs must be http(s)'),
    events: z.array(WebhookEventPatternSchema).min(1).max(50).default(['*']),
    /** Signing secret. Generated when omitted. */
    secret: z.string().min(16).max(200).optional(),
    active: z.boolean().default(true),
  })
  .strict();
export type CreateWebhookInput = z.input<typeof CreateWebhookSchema>;

export const UpdateWebhookSchema = z
  .object({
    url: z.string().url().max(2000).optional(),
    events: z.array(WebhookEventPatternSchema).min(1).max(50).optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type UpdateWebhookInput = z.infer<typeof UpdateWebhookSchema>;

export interface WebhookView {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  versionNumber: number;
  createdAt: string;
  lastDelivery: WebhookDeliveryView | null;
}

export interface CreatedWebhookView extends WebhookView {
  /** Shown once: use it to check the X-RM-Signature-256 header. */
  secret: string;
}

export interface WebhookDeliveryView {
  id: string;
  auditSeq: number;
  event: string;
  ok: boolean;
  statusCode: number | null;
  error: string | null;
  attempts: number;
  deliveredAt: string;
}

/** The JSON body of every webhook call. */
export interface WebhookPayload {
  id: string;
  event: string;
  project: string;
  seq: number;
  occurredAt: string;
  actor: { username: string };
  entity: { type: string; id: string; uri: string | null };
  before: unknown;
  after: unknown;
  reason: string | null;
}

export function eventMatches(patterns: string[], action: string): boolean {
  return patterns.some((p) => p === '*' || p === action || (p.endsWith('.*') && action.startsWith(p.slice(0, -1))));
}

export const SetGitIntegrationSchema = z
  .object({
    repoUrl: z.string().url().max(2000).optional(),
    /** Rotate the shared secret. */
    regenerateSecret: z.boolean().default(false),
  })
  .strict();
export type SetGitIntegrationInput = z.input<typeof SetGitIntegrationSchema>;

export interface GitIntegrationView {
  repoUrl: string | null;
  /** The URL to give GitHub/GitLab as the push webhook. */
  hookPath: string;
  /** Shared secret for the X-Hub-Signature-256 (GitHub) or X-Gitlab-Token header. */
  secret: string;
  updatedAt: string;
}

export const EXTERNAL_REF_KINDS = ['commit', 'pull_request', 'build', 'issue', 'other'] as const;
export const ExternalRefKindSchema = z.enum(EXTERNAL_REF_KINDS);
export type ExternalRefKind = z.infer<typeof ExternalRefKindSchema>;

export const CreateExternalRefSchema = z
  .object({
    artifactKey: ArtifactKeySchema,
    kind: ExternalRefKindSchema,
    url: z.string().url().max(2000),
    ref: z.string().max(200).optional(),
    title: z.string().max(500).optional(),
  })
  .strict();
export type CreateExternalRefInput = z.infer<typeof CreateExternalRefSchema>;

export const DeleteExternalRefSchema = z.object({ reason: ReasonSchema }).strict();

export interface ExternalRefView {
  id: string;
  artifactKey: string;
  kind: ExternalRefKind;
  url: string;
  ref: string | null;
  title: string | null;
  source: 'git' | 'ci' | 'api' | 'manual';
  createdAt: string;
  createdBy: { id: string; username: string };
}

export interface GitPushResultView {
  commits: number;
  referenced: { artifactKey: string; kind: ExternalRefKind; url: string }[];
  unknownKeys: string[];
}
