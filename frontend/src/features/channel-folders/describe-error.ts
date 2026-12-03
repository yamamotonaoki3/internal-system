import type { ApiError } from "../../services/api-client";

export function isApiError(error: unknown): error is ApiError {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    "code" in error &&
    "message" in error
  );
}
export function describeError(error: unknown): string {
  return isApiError(error)
    ? error.message
    : "エラーが発生しました。時間をおいて、もう一度お試しください";
}
export function isForbidden(error: unknown): boolean {
  return isApiError(error) && error.code === "FORBIDDEN";
}
