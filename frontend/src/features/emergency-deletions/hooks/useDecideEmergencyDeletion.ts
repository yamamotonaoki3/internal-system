import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { authKeys, useReauth, type SessionInfo } from "../../auth";
import {
  captureSession,
  confirmAnnouncementMessageDeleted,
  isSameSession,
} from "../../messages";
import {
  isSessionUserMismatchError,
  readPostError,
} from "../../../services/api-client";
import { decideEmergencyDeletion } from "../api/emergency-deletion-api";

export function canReviewEmergencyDeletions(session: SessionInfo | undefined) {
  return (
    session?.permissions?.includes("perm.announcement.edit_delete") === true
  );
}

export type DecisionOutcome =
  | { kind: "success" | "forbidden" | "unknown" | "notSent" }
  | { kind: "refreshError" | "field" | "reauth" | "error"; message: string };

export type EmergencyDeletionDecisionTarget = {
  id: string;
  messageId: string;
  roomId: string;
  parentMessageId: string | null;
};

const decisionListeners = new WeakMap<QueryClient, Set<() => void>>();

export function subscribeToEmergencyDeletionDecisions(
  client: QueryClient,
  onConfirmed: () => void,
) {
  const listeners = decisionListeners.get(client) ?? new Set<() => void>();
  decisionListeners.set(client, listeners);
  listeners.add(onConfirmed);
  return () => {
    listeners.delete(onConfirmed);
  };
}

function describeDecisionFailure(error: unknown): DecisionOutcome {
  if (isSessionUserMismatchError(error)) return { kind: "notSent" };
  const failure = readPostError(error);
  if (failure === null || failure.status === 0 || failure.status >= 500)
    return { kind: "unknown" };
  switch (failure.status) {
    case 401:
      return { kind: "notSent" };
    case 403:
      if (failure.code === "FORBIDDEN") return { kind: "forbidden" };
      if (failure.code === "REAUTH_REQUIRED")
        return { kind: "reauth", message: "再認証が必要です" };
      break;
    case 404:
      return {
        kind: "refreshError",
        message: "この申請は見つかりませんでした",
      };
    case 409:
      return { kind: "refreshError", message: failure.message };
    case 422:
      if (failure.fields?.includes("reason"))
        return { kind: "field", message: failure.message };
      break;
  }
  return { kind: "error", message: failure.message };
}

export function useDecideEmergencyDeletion() {
  const client = useQueryClient();
  const { withReauth } = useReauth();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const abort = useCallback(() => {
    active.current?.abort();
    setPending(false);
  }, []);
  useLayoutEffect(() => () => active.current?.abort(), []);

  async function submit(
    action: "approve" | "reject",
    { id, ...target }: EmergencyDeletionDecisionTarget,
    reason: string | null = null,
  ): Promise<DecisionOutcome> {
    if (active.current !== null) return { kind: "notSent" };
    const session = captureSession(client);
    const operation = new AbortController();
    const request = new AbortController();
    const current = () =>
      !operation.signal.aborted &&
      isSameSession(client, session) &&
      canReviewEmergencyDeletions(
        client.getQueryData<SessionInfo>(authKeys.session),
      );
    const stop = client.getQueryCache().subscribe((event) => {
      if (event.query !== session.query || isSameSession(client, session))
        return;
      operation.abort();
      request.abort();
    });
    active.current = operation;
    setPending(true);
    let sent = false;
    try {
      await withReauth(
        action === "approve" ? "緊急削除の承認" : "緊急削除の却下",
        async () => {
          if (!current()) return;
          sent = true;
          // 同じセッションなら離脱後も確定した結果を反映するため、送信後は別の signal で管理する。
          await decideEmergencyDeletion(id, action, reason, request.signal);
        },
        operation.signal,
      );
      if (sent && isSameSession(client, session)) {
        decisionListeners.get(client)?.forEach((onConfirmed) => onConfirmed());
        if (action === "approve")
          await confirmAnnouncementMessageDeleted(client, target, session);
      }
      return { kind: sent && current() ? "success" : "notSent" };
    } catch (error) {
      return sent && current()
        ? describeDecisionFailure(error)
        : { kind: "notSent" };
    } finally {
      stop();
      active.current = null;
      if (!operation.signal.aborted) setPending(false);
    }
  }

  return { submit, pending, abort };
}
