import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { ProblemError } from '../domain/errors.js';
import type { Logger } from '../logger.js';

function sendProblem(res: Response, error: ProblemError): void {
  res
    .status(error.status)
    .type('application/problem+json')
    .json({
      type: `https://chantier.example/problems/${error.code}`,
      title: error.title,
      status: error.status,
      code: error.code,
      detail: error.detail,
      correlationId: res.locals.correlationId,
    });
}

export const notFound: RequestHandler = () => {
  throw new ProblemError(404, 'not_found', 'Resource not found');
};

/** Maps errors thrown by body-parser, such as malformed JSON or an oversized body. */
function fromClientError(error: unknown): ProblemError | undefined {
  const { type, status } = error as { type?: unknown; status?: unknown };
  if (type === 'entity.parse.failed') {
    return new ProblemError(400, 'malformed_json', 'Request body is not valid JSON');
  }
  if (type === 'entity.too.large') {
    return new ProblemError(413, 'payload_too_large', 'Request body is too large');
  }
  if (typeof type === 'string' && typeof status === 'number' && status >= 400 && status < 500) {
    return new ProblemError(status, 'bad_request', 'Request could not be read');
  }
  return undefined;
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const problem = error instanceof ProblemError ? error : fromClientError(error);
  if (problem) {
    sendProblem(res, problem);
    return;
  }

  // The stack stays in the logs. The caller only gets the correlation id.
  (res.locals.log as Logger).error({ err: error }, 'unhandled error');
  sendProblem(res, new ProblemError(500, 'internal_error', 'Internal server error'));
};
