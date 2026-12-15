import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/common/app-setup';
import { loadConfig } from '../src/config';
import { DevTokenVerifier, type TokenVerifier } from '../src/auth/token-verifier';
import { TEST_DATABASE_URL } from './global-setup';

export const SECRET = 'test-secret-test-secret-test-secret';

export interface TestApp {
  app: INestApplication;
  http: ReturnType<typeof request>;
  token(username: string): Promise<string>;
  close(): Promise<void>;
}

export async function createTestApp(verifier?: TokenVerifier): Promise<TestApp> {
  const config = loadConfig({ DATABASE_URL: TEST_DATABASE_URL, AUTH_MODE: 'dev', DEV_JWT_SECRET: SECRET, WEBHOOK_POLL_MS: '0' } as NodeJS.ProcessEnv);
  const dev = new DevTokenVerifier(SECRET);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot({ config, verifier: verifier ?? dev })] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false, rawBody: true });
  configureApp(app);
  await app.init();
  return {
    app,
    http: request(app.getHttpServer()),
    token: (u) => dev.mint(u),
    close: () => app.close(),
  };
}

/** Direct SQL access, bypassing the API, to prove the database itself enforces the rules. */
export async function withSql<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: TEST_DATABASE_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

let counter = 0;
export function uniqueProjectKey(base = 'P'): string {
  counter++;
  return `${base}${Date.now().toString(36).toUpperCase().slice(-5)}${counter}`.replace(/[^A-Z0-9]/g, '').slice(0, 16);
}

/** A client bound to one user's bearer token. */
export class Api {
  constructor(
    private readonly t: TestApp,
    readonly bearer: string,
  ) {}

  static async as(t: TestApp, username: string): Promise<Api> {
    const api = new Api(t, await t.token(username));
    await api.get('/api/v1/me').expect(200); // provisions the user
    return api;
  }

  get(path: string) {
    return this.t.http.get(path).set('Authorization', `Bearer ${this.bearer}`);
  }
  post(path: string, body?: unknown, ifMatch?: number) {
    const r = this.t.http.post(path).set('Authorization', `Bearer ${this.bearer}`);
    if (ifMatch !== undefined) r.set('If-Match', `"${ifMatch}"`);
    return r.send(body as object);
  }
  patch(path: string, body: unknown, ifMatch?: number) {
    const r = this.t.http.patch(path).set('Authorization', `Bearer ${this.bearer}`);
    if (ifMatch !== undefined) r.set('If-Match', `"${ifMatch}"`);
    return r.send(body as object);
  }
  put(path: string, body: unknown) {
    return this.t.http.put(path).set('Authorization', `Bearer ${this.bearer}`).send(body as object);
  }
  delete(path: string, body?: unknown, ifMatch?: number) {
    const r = this.t.http.delete(path).set('Authorization', `Bearer ${this.bearer}`);
    if (ifMatch !== undefined) r.set('If-Match', `"${ifMatch}"`);
    return r.send(body as object);
  }
}

export async function setupProject(t: TestApp, admin: Api): Promise<string> {
  const key = uniqueProjectKey();
  await admin.post('/api/v1/projects', { key, name: `Project ${key}` }).expect(201);
  return key;
}

export const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
