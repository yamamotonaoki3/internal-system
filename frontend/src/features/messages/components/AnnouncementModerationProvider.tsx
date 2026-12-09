import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ChangeRequestKind } from "../../../../../shared/announcement-rules";
import { changeRequestKeys } from "../api/query-keys";
import { changeRequestNoticeText } from "../hooks/announcement-notice-text";
import type { AnnouncementOutcome } from "../hooks/announcement-outcome";
import { refetchTargetMessage } from "../hooks/refetch-target-message";
import { refreshChangeRequestMarks } from "../hooks/refresh-change-request-marks";
import {
  isSameSession,
  type SessionSnapshot,
} from "../hooks/replace-message-reactions";
import {
  AnnouncementModerationContext,
  type AnnouncementActionTarget,
} from "../hooks/useAnnouncementModeration";
import { useRoomChangeRequestContext } from "../hooks/useRoomChangeRequests";
import {
  AnnouncementActionNotice,
  type AnnouncementNoticeStatus,
} from "./AnnouncementActionNotice";
import { DirectDeleteDialog } from "./DirectDeleteDialog";
import { ChangeRequestDialog } from "./ChangeRequestDialog";

type Notice = {
  target: AnnouncementActionTarget;
  session: SessionSnapshot;
  status: AnnouncementNoticeStatus;
  message?: string;
};

type Operation =
  { type: "delete" } | { type: "changeRequest"; kind: ChangeRequestKind };
type Dialog = {
  id: number;
  target: AnnouncementActionTarget;
  operation: Operation;
};
type RequestNotice = {
  id: number;
  target: AnnouncementActionTarget;
  kind: ChangeRequestKind;
  session: SessionSnapshot;
  check?: {
    id: number;
    dataUpdateCount: number;
    errorUpdateCount: number;
    running: boolean;
    message?: string;
  };
};

function checkedStatus(
  request: RequestNotice,
  room: ReturnType<typeof useRoomChangeRequestContext>,
  state: { dataUpdateCount: number; errorUpdateCount: number } | undefined,
) {
  if (request.check === undefined) return "done";
  const { check, target, kind } = request;
  if (room?.marks.fetchStatus === "fetching" || check.running)
    return "checking";
  const settled =
    state !== undefined &&
    (state.dataUpdateCount > check.dataUpdateCount ||
      state.errorUpdateCount > check.errorUpdateCount);
  if (!settled || room?.marks.status !== "success") return "failed";
  return room.kindsOf(target.messageId).includes(kind) ? "present" : "absent";
}

export function AnnouncementModerationProvider({
  selfId,
  enabled,
  role,
  children,
}: {
  selfId: string | undefined;
  enabled: boolean;
  role: "admin" | "owner" | null;
  children: (controls: { notice: ReactNode; dialog: ReactNode }) => ReactNode;
}) {
  const client = useQueryClient();
  const room = useRoomChangeRequestContext();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [requestNotice, setRequestNotice] = useState<RequestNotice | null>(
    null,
  );
  const nextId = useRef(0);
  const activeDialog = useRef<number | null>(null);
  const checking = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => checking.current?.abort(), []);

  function open(target: AnnouncementActionTarget, operation: Operation) {
    checking.current?.abort();
    setNotice(null);
    setRequestNotice(null);
    const id = ++nextId.current;
    activeDialog.current = id;
    setDialog({ id, target, operation });
  }

  function close(id: number) {
    if (activeDialog.current !== id) return;
    activeDialog.current = null;
    setDialog(null);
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
      if (
        status === "deleted" &&
        isSameSession(client, session) &&
        room?.roomId === target.roomId
      )
        room.store.confirmDeleted(target.messageId);
    } catch {
      status = "failed";
    } finally {
      if (checking.current === operation) checking.current = null;
    }
    if (!operation.signal.aborted && isSameSession(client, session))
      setNotice({ ...request, status });
  }

  async function checkRequest(request: RequestNotice, message?: string) {
    if (!isSameSession(client, request.session)) return;
    const id = ++nextId.current;
    const state = client.getQueryState(
      changeRequestKeys.marks(request.target.roomId),
    );
    const check = {
      id,
      running: true,
      dataUpdateCount: state?.dataUpdateCount ?? 0,
      errorUpdateCount: state?.errorUpdateCount ?? 0,
      message,
    };
    setRequestNotice({ ...request, check });
    await refreshChangeRequestMarks(client, request.target.roomId);
    if (isSameSession(client, request.session)) {
      setRequestNotice((current) =>
        current?.id === request.id && current.check?.id === id
          ? {
              ...request,
              check: { ...check, running: false, message: undefined },
            }
          : current,
      );
    }
  }

  function handleOutcome(dialog: Dialog, result: AnnouncementOutcome) {
    if (
      activeDialog.current !== dialog.id ||
      !isSameSession(client, result.session)
    )
      return;
    close(dialog.id);
    const { target, operation } = dialog;
    if (operation.type === "changeRequest") {
      const request = {
        id: dialog.id,
        target,
        kind: operation.kind,
        session: result.session,
      };
      if (result.kind === "done") setRequestNotice(request);
      if (result.kind === "check") void checkRequest(request, result.message);
      return;
    }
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

  const requestStatus =
    requestNotice !== null && isSameSession(client, requestNotice.session)
      ? checkedStatus(
          requestNotice,
          room,
          client.getQueryState(
            changeRequestKeys.marks(requestNotice.target.roomId),
          ),
        )
      : null;

  return (
    <AnnouncementModerationContext
      value={
        enabled && selfId !== undefined && role !== null
          ? {
              selfId,
              role,
              openDelete: (target) => open(target, { type: "delete" }),
              openChangeRequest: (target, kind) =>
                open(target, { type: "changeRequest", kind }),
            }
          : null
      }
    >
      {children({
        notice:
          requestNotice !== null && requestStatus !== null ? (
            <AnnouncementActionNotice
              status={requestStatus === "absent" ? "present" : requestStatus}
              text={changeRequestNoticeText(requestNotice.kind, requestStatus)}
              message={
                requestStatus === "checking"
                  ? requestNotice.check?.message
                  : undefined
              }
              onRetry={() => void checkRequest(requestNotice)}
            />
          ) : (
            notice && (
              <AnnouncementActionNotice
                status={notice.status}
                message={notice.message}
                onRetry={() => void check(notice)}
              />
            )
          ),
        dialog:
          dialog &&
          (dialog.operation.type === "delete" ? (
            <DirectDeleteDialog
              key={dialog.id}
              target={dialog.target}
              onClose={() => close(dialog.id)}
              onOutcome={(result) => handleOutcome(dialog, result)}
            />
          ) : (
            <ChangeRequestDialog
              key={dialog.id}
              target={dialog.target}
              kind={dialog.operation.kind}
              onClose={() => close(dialog.id)}
              onOutcome={(result) => handleOutcome(dialog, result)}
            />
          )),
      })}
    </AnnouncementModerationContext>
  );
}
