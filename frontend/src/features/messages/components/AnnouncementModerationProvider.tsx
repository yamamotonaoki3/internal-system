import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { refetchTargetMessage } from "../hooks/refetch-target-message";
import {
  isSameSession,
  type SessionSnapshot,
} from "../hooks/replace-message-reactions";
import {
  AnnouncementModerationContext,
  type AnnouncementActionTarget,
} from "../hooks/useAnnouncementModeration";
import type { AnnouncementDeleteOutcome } from "../hooks/useDirectDeleteMessage";
import {
  AnnouncementActionNotice,
  type AnnouncementNoticeStatus,
} from "./AnnouncementActionNotice";
import { DirectDeleteDialog } from "./DirectDeleteDialog";

type Notice = {
  target: AnnouncementActionTarget;
  session: SessionSnapshot;
  status: AnnouncementNoticeStatus;
  message?: string;
};

export function AnnouncementModerationProvider({
  selfId,
  enabled,
  children,
}: {
  selfId: string | undefined;
  enabled: boolean;
  children: (controls: ReactNode) => ReactNode;
}) {
  const client = useQueryClient();
  const [dialog, setDialog] = useState<AnnouncementActionTarget | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const checking = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => checking.current?.abort(), []);

  function openDelete(target: AnnouncementActionTarget) {
    checking.current?.abort();
    setNotice(null);
    setDialog(target);
  }

  async function check(request: Notice) {
    const { target, session } = request;
    if (!isSameSession(client, session)) return;
    checking.current?.abort();
    const operation = new AbortController();
    checking.current = operation;
    setNotice({ ...request, status: "checking" });
    let status: AnnouncementNoticeStatus;
    try {
      const current = await refetchTargetMessage(
        client,
        target,
        session,
        operation.signal,
      );
      status =
        current === null ? "failed" : current.deleted ? "deleted" : "present";
    } catch {
      status = "failed";
    } finally {
      if (checking.current === operation) checking.current = null;
    }
    if (!operation.signal.aborted && isSameSession(client, session))
      setNotice({ ...request, status });
  }

  function handleOutcome(
    target: AnnouncementActionTarget,
    result: AnnouncementDeleteOutcome,
  ) {
    if (!isSameSession(client, result.session)) return;
    setDialog(null);
    if (result.kind === "done")
      setNotice({ target, status: "done", session: result.session });
    if (result.kind === "check")
      void check({
        target,
        status: "checking",
        session: result.session,
        message: result.message,
      });
  }

  return (
    <AnnouncementModerationContext
      value={enabled && selfId !== undefined ? { selfId, openDelete } : null}
    >
      {children(
        <>
          {notice && (
            <AnnouncementActionNotice
              status={notice.status}
              message={notice.message}
              onRetry={() => void check(notice)}
            />
          )}
          {dialog && (
            <DirectDeleteDialog
              target={dialog}
              onClose={() => setDialog(null)}
              onOutcome={(result) => handleOutcome(dialog, result)}
            />
          )}
        </>,
      )}
    </AnnouncementModerationContext>
  );
}
