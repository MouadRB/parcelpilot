/**
 * Application error carrying an HTTP status and a stable machine-readable code.
 * Converted to `{ error: { code, message, details }, correlationId }` by the error handler.
 */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (code: string, message: string, details?: unknown) => new AppError(400, code, message, details);
export const unauthorized = (message = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'You are not allowed to perform this action') => new AppError(403, 'FORBIDDEN', message);
export const notFound = (resource: string, id?: string) =>
  new AppError(404, 'NOT_FOUND', id ? `${resource} ${id} not found` : `${resource} not found`);
export const conflict = (code: string, message: string, details?: unknown) => new AppError(409, code, message, details);
export const unprocessable = (code: string, message: string, details?: unknown) => new AppError(422, code, message, details);
export const serviceUnavailable = (code: string, message: string, details?: unknown) =>
  new AppError(503, code, message, details);
