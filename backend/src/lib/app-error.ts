// アプリ独自のエラー（C-73）。想定できるエラーはこれで投げ、エラーハンドラでHTTPステータスとエラーコードに変換する。
export type AppErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHENTICATED"
  | "INVALID_CREDENTIALS"
  | "PASSWORD_CHANGE_REQUIRED"
  | "REAUTH_FAILED"
  | "REAUTH_REQUIRED"
  | "FORBIDDEN"
  | "FORBIDDEN_ORIGIN"
  | "NOT_FOUND"
  | "CHANNEL_DELETED"
  | "CONFLICT"
  | "SESSION_USER_MISMATCH"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE";

const STATUS: Record<AppErrorCode, 401 | 403 | 404 | 409 | 422 | 429 | 503> = {
  VALIDATION_ERROR: 422,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  PASSWORD_CHANGE_REQUIRED: 403,
  REAUTH_FAILED: 403,
  REAUTH_REQUIRED: 403,
  FORBIDDEN: 403,
  FORBIDDEN_ORIGIN: 403,
  NOT_FOUND: 404,
  CHANNEL_DELETED: 404,
  CONFLICT: 409,
  SESSION_USER_MISMATCH: 409,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
};

export const CHANNEL_DELETED_MESSAGE = "このチャンネルは削除されました";

export class AppError extends Error {
  constructor(
    readonly code: AppErrorCode,
    readonly userMessage: string,
    readonly details: Record<string, unknown> = {},
    options?: { cause?: unknown },
  ) {
    super(userMessage, options);
    this.name = "AppError";
  }

  get status() {
    return STATUS[this.code];
  }
}
