import {
  isConflictError,
  isSessionUserMismatchError,
  readPostError,
} from "../../../services/api-client";
import { describeError, isApiError } from "../describe-error";
import type { SessionSnapshot } from "./replace-message-reactions";

export type AnnouncementOutcome =
  | { kind: "done"; session: SessionSnapshot }
  | { kind: "check"; session: SessionSnapshot; message?: string }
  | { kind: "dismiss"; session: SessionSnapshot };

export type AnnouncementSubmission =
  | AnnouncementOutcome
  | { kind: "notSent" }
  | { kind: "field" | "error"; message: string };

export function readFailure(
  error: unknown,
  session: SessionSnapshot,
): AnnouncementSubmission {
  const apiError = readPostError(error);
  const status = isApiError(error) ? error.status : undefined;
  if (status === 401 || isSessionUserMismatchError(error))
    return { kind: "dismiss", session };
  if (isConflictError(error))
    return { kind: "check", message: describeError(error), session };
  if (apiError?.status === 0 || (status !== undefined && status >= 500))
    return { kind: "check", session };
  if (
    apiError?.code === "VALIDATION_ERROR" &&
    apiError.fields?.includes("reason")
  )
    return { kind: "field", message: apiError.message };
  return { kind: "error", message: describeError(error) };
}
