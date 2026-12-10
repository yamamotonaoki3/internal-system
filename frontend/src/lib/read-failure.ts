import { isSessionUserMismatchError } from "../services/api-client";

function readStatus(error: unknown): unknown {
  return typeof error === "object" && error !== null && "status" in error
    ? error.status
    : undefined;
}

export function isReadDenial(error: unknown): boolean {
  const status = readStatus(error);
  return status === 403 || status === 404;
}

export function isTransientReadFailure(error: unknown): boolean {
  return (
    error != null &&
    readStatus(error) !== 401 &&
    !isReadDenial(error) &&
    !isSessionUserMismatchError(error)
  );
}
