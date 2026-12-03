import type { ApiError } from "../../services/api-client";

export function isApiError(error: unknown): error is ApiError {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    "status" in error &&
    typeof error.status === "number" &&
    "message" in error &&
    typeof error.message === "string"
  );
}

export function describeError(error: unknown): string {
  return isApiError(error)
    ? error.message
    : "エラーが発生しました。時間をおいて、もう一度お試しください";
}
