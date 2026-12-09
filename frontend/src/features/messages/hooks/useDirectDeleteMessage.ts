import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import { useReauth } from "../../auth";
import { deleteMessage } from "../api/message-api";
import { NotSentError } from "../describe-error";
import {
  markThreadParentDeletedForSession,
  replaceMessageForSession,
  toDeletedAnnouncementMessage,
  type AnnouncementTarget,
} from "./announcement-cache";
import { captureSession, isSameSession } from "./replace-message-reactions";
import {
  readFailure,
  type AnnouncementOutcome,
  type AnnouncementSubmission,
} from "./announcement-outcome";
import { refreshChangeRequestMarks } from "./refresh-change-request-marks";
import { confirmChangeRequestTargetDeleted } from "./change-request-detail-store";

export type AnnouncementDeleteOutcome = AnnouncementOutcome;

export function useDirectDeleteMessage(): (
  target: AnnouncementTarget,
  reason: string,
) => Promise<AnnouncementSubmission> {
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
          async () => {
            // 再認証を待っている間に利用者が替わると、古い画面からの DELETE を出さない。
            if (!isCurrent()) throw new NotSentError();
            sent = true;
            await deleteMessage(target.messageId, reason);
            confirmChangeRequestTargetDeleted(
              client,
              target.roomId,
              target.messageId,
            );
            if (isSameSession(client, session))
              void refreshChangeRequestMarks(client, target.roomId);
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
