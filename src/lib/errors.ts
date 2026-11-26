/** HTTP-aware application error. The message is always safe to show to clients. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string) => new AppError(400, message);
export const unauthorized = (message = 'Authentication required') => new AppError(401, message);
export const forbidden = (message: string) => new AppError(403, message);
export const notFound = (message: string) => new AppError(404, message);
export const conflict = (message: string) => new AppError(409, message);

/** Upstream AI provider failure. `detail` is logged server-side only, never returned to clients. */
export class AiServiceError extends AppError {
  constructor(
    message: string,
    public readonly detail?: string,
  ) {
    super(502, message);
    this.name = 'AiServiceError';
  }
}

/** Standard error body shape (docs/API.md): { status, message, timestamp } */
export const errorBody = (status: number, message: string) => ({
  status,
  message,
  timestamp: new Date().toISOString(),
});
