import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import type { ChangeRequestKind } from "../../../../../shared/announcement-rules";
import { createChangeRequest } from "../api/change-request-api";
import {
  readFailure,
  type AnnouncementSubmission,
} from "./announcement-outcome";
import { refreshChangeRequestMarks } from "./refresh-change-request-marks";
import { captureSession, isSameSession } from "./replace-message-reactions";
import type { AnnouncementActionTarget } from "./useAnnouncementModeration";

// 理由と作成結果を MutationCache に保持しない。ダイアログは開いた回ごとに作り直す。
export function useCreateChangeRequest(): (
  target: AnnouncementActionTarget,
  kind: ChangeRequestKind,
  reason: string | null,
) => Promise<AnnouncementSubmission> {
  const client = useQueryClient();
  const alive = useRef(false);
  const sending = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  return async (target, kind, reason) => {
    if (sending.current) return { kind: "notSent" };
    sending.current = true;
    const session = captureSession(client);
    const isCurrent = () => alive.current && isSameSession(client, session);
    try {
      await createChangeRequest(target.messageId, kind, reason);
      if (isSameSession(client, session))
        void refreshChangeRequestMarks(client, target.roomId);
      return isCurrent() ? { kind: "done", session } : { kind: "notSent" };
    } catch (error) {
      return isCurrent() ? readFailure(error, session) : { kind: "notSent" };
    } finally {
      sending.current = false;
    }
  };
}
