import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import {
  isConflictError,
  isSessionUserMismatchError,
  readPostError,
} from "../../../services/api-client";
import { useReauth } from "../../auth";
import { deleteMessage } from "../api/message-api";
import { describeError, isApiError, NotSentError } from "../describe-error";
import {
  markThreadParentDeletedForSession,
  replaceMessageForSession,
  toDeletedAnnouncementMessage,
  type AnnouncementTarget,
} from "./announcement-cache";
import {
  captureSession,
  isSameSession,
  type SessionSnapshot,
} from "./replace-message-reactions";

export type AnnouncementDeleteOutcome =
  | { kind: "done"; session: SessionSnapshot }
  | { kind: "check"; session: SessionSnapshot; message?: string }
  | { kind: "dismiss"; session: SessionSnapshot };

type DeleteResult =
  | AnnouncementDeleteOutcome
  | { kind: "notSent" }
  | { kind: "field" | "error"; message: string };

function readFailure(error: unknown, session: SessionSnapshot): DeleteResult {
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

export function useDirectDeleteMessage(): (
  target: AnnouncementTarget,
  reason: string,
) => Promise<DeleteResult> {
  const client = useQueryClient();
  const { withReauth } = useReauth();
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  return async (target, reason) => {
    if (pending.current !== null) return { kind: "notSent" };
    const session = captureSession(client);
    const operation = new AbortController();
    pending.current = operation;
    const isCurrent = () =>
      !operation.signal.aborted && isSameSession(client, session);
    const unsubscribe = client.getQueryCache().subscribe(() => {
      if (!isSameSession(client, session)) operation.abort();
    });
    let sent = false;
    try {
      try {
        await withReauth(
          "お知らせの投稿の削除",
          () => {
            // 再認証を待っている間に利用者が替わると、古い画面からの DELETE を出さない。
            if (!isCurrent()) throw new NotSentError();
            sent = true;
            return deleteMessage(target.messageId, reason);
          },
          operation.signal,
        );
      } catch (error) {
        return !sent || !isCurrent()
          ? { kind: "notSent" }
          : readFailure(error, session);
      }
      if (!isCurrent()) return { kind: "notSent" };
      const applied =
        target.parentMessageId === null
          ? await markThreadParentDeletedForSession(client, target, session)
          : await replaceMessageForSession(
              client,
              target,
              session,
              toDeletedAnnouncementMessage,
            );
      if (!isCurrent()) return { kind: "notSent" };
      return { kind: applied ? "done" : "check", session };
    } finally {
      unsubscribe();
      pending.current = null;
    }
  };
}
