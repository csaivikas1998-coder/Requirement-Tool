import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request } from 'express';
import { badRequest } from './errors';

/** Content types sent as a file in the request body (imports, JUnit reports, templates). */
export const FILE_CONTENT_TYPES = [
  'application/octet-stream',
  'application/xml',
  'text/xml',
  'application/zip',
  'application/reqif+xml',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

/** Shared by main.ts and the tests: body parsers for JSON and uploaded files. */
export function configureApp(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: '20mb' });
  app.useBodyParser('raw', { type: FILE_CONTENT_TYPES, limit: '100mb' });
}

/** The uploaded file of a request whose body is the file itself. */
export function fileBody(req: Request): Buffer {
  const b = req.body as unknown;
  if (Buffer.isBuffer(b) && b.length > 0) return b;
  throw badRequest(`send the file as the request body with Content-Type ${FILE_CONTENT_TYPES[0]} (or the file's own type)`);
}
