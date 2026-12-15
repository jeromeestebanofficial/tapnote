export type ErrorCode =
  | 'INVALID'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'NOT_INITIALIZED'
  | 'DAEMON_NOT_RUNNING'
  | 'DAEMON_ALREADY_RUNNING'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'WORKER_FAILED'
  | 'HTTP_ERROR'
  | 'IO_ERROR';

const STATUS: Record<ErrorCode, number> = {
  INVALID: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  NOT_INITIALIZED: 400,
  DAEMON_NOT_RUNNING: 503,
  DAEMON_ALREADY_RUNNING: 409,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  WORKER_FAILED: 500,
  HTTP_ERROR: 500,
  IO_ERROR: 500,
};

/** An expected error with a message that is safe and useful to show to the developer. */
export class TapnoteError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, options: { status?: number; details?: unknown } = {}) {
    super(message);
    this.name = 'TapnoteError';
    this.code = code;
    this.status = options.status ?? STATUS[code];
    this.details = options.details;
  }
}

export function isTapnoteError(error: unknown, code?: ErrorCode): error is TapnoteError {
  return error instanceof TapnoteError && (code === undefined || error.code === code);
}
