import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AiServiceError, AppError, errorBody } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json(errorBody(404, `No route for ${req.method} ${req.path}`));
}

// Express recognises error middleware by its four-argument signature.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) return;

  if (err instanceof ZodError) {
    const message = [...new Set(err.issues.map((i) => i.message))].join('; ');
    res.status(400).json(errorBody(400, message));
    return;
  }
  if (err instanceof AiServiceError) {
    logger.error('AI service error', { path: req.path, detail: err.detail ?? err.message });
    res.status(err.status).json(errorBody(err.status, err.message));
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json(errorBody(err.status, err.message));
    return;
  }

  // body-parser errors carry an HTTP status and a `type`
  const httpErr = err as { status?: number; type?: string };
  if (httpErr?.type === 'entity.parse.failed') {
    res.status(400).json(errorBody(400, 'Malformed JSON request body'));
    return;
  }
  if (httpErr?.type === 'entity.too.large') {
    res.status(413).json(errorBody(413, 'Request body is too large'));
    return;
  }

  logger.error('Unhandled error', { path: req.path, error: err instanceof Error ? err.stack : String(err) });
  res.status(500).json(errorBody(500, 'An unexpected error occurred. Please try again.'));
}
