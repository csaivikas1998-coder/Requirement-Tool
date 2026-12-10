import type { Response } from 'express';
import { preconditionRequired, badRequest } from './errors';

/** ETags are the quoted version number, e.g. "3". */
export function setEtag(res: Response, version: number): void {
  res.setHeader('ETag', `"${version}"`);
}

/** Parse a required If-Match header into the version number the client last saw. */
export function requireIfMatch(header: string | undefined): number {
  if (!header) throw preconditionRequired();
  const m = /^(?:W\/)?"?(\d+)"?$/.exec(header.trim());
  if (!m) throw badRequest('If-Match must be the ETag returned by the server, e.g. "3"');
  return Number(m[1]);
}
