import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from './common/app-setup';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { migrate } from './db/migrate';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  if (process.env.MIGRATE_ON_START !== 'false') await migrate(config.DATABASE_URL);
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot({ config }), { rawBody: true });
  configureApp(app);
  app.enableCors({ origin: config.CORS_ORIGIN.split(','), exposedHeaders: ['ETag', 'Location'] });
  // API responses are live data: never let a browser or proxy serve a stale copy.
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.enableShutdownHooks();
  await app.listen(config.PORT);
  if (config.AUTH_MODE === 'dev') console.warn('AUTH_MODE=dev: anyone can sign in as anyone. Do not use in production.');
  console.log(`API listening on http://localhost:${config.PORT}`);
}

void bootstrap();
