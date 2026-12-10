import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ZodError, type ZodTypeAny, type z } from 'zod';

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'bad_request', message, details);
export const unauthorized = (message = 'authentication required') => new AppError(401, 'unauthorized', message);
export const forbidden = (message = 'you do not have permission for this action') => new AppError(403, 'forbidden', message);
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (message: string, details?: unknown) => new AppError(409, 'conflict', message, details);
export const preconditionFailed = (message: string, details?: unknown) => new AppError(412, 'version_conflict', message, details);
export const preconditionRequired = () => new AppError(428, 'precondition_required', 'If-Match header with the current version is required');
export const unprocessable = (message: string, details?: unknown) => new AppError(422, 'validation_failed', message, details);

export function parseBody<S extends ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw zodToError(r.error);
  return r.data;
}

function zodToError(err: ZodError): AppError {
  return badRequest(
    'request validation failed',
    err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );
}

interface PgError {
  code?: string;
  message: string;
  constraint?: string;
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('ErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let err: AppError;
    if (exception instanceof AppError) err = exception;
    else if (exception instanceof ZodError) err = zodToError(exception);
    else if (exception instanceof HttpException) {
      err = new AppError(exception.getStatus(), 'http_error', exception.message);
    } else if (isPgError(exception) && exception.code === '23505') {
      err = conflict('a record with these values already exists', { constraint: exception.constraint });
    } else if (isPgError(exception) && exception.code === '23001') {
      // restrict_violation: raised by the integrity triggers.
      err = conflict(exception.message);
    } else {
      this.log.error(exception);
      err = new AppError(500, 'internal_error', 'internal server error');
    }
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
}

function isPgError(e: unknown): e is PgError {
  return typeof e === 'object' && e !== null && 'code' in e && typeof (e as PgError).code === 'string';
}
