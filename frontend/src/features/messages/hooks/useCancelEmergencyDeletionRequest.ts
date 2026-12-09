import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { cancelEmergencyDeletion } from "../api/emergency-deletion-api";
import { readFailure } from "./announcement-outcome";
import type { ChangeRequestDetailStore } from "./change-request-detail-store";
import { refreshChangeRequestMarks } from "./refresh-change-request-marks";
import { captureSession, isSameSession } from "./replace-message-reactions";
import {
  useAnnouncementModeration,
  type AnnouncementActionTarget,
  type EmergencyOutcome,
} from "./useAnnouncementModeration";

export function useCancelEmergencyDeletionRequest() {
  const client = useQueryClient();
  const moderation = useAnnouncementModeration();
  const sending = useRef(false);

  return async (
    target: AnnouncementActionTarget,
    requestId: string,
    { store, openId }: { store: ChangeRequestDetailStore; openId: number },
  ) => {
    if (moderation === null || sending.current || !store.isVisible(openId))
      return;
    const session = captureSession(client);
    if (session.userId !== moderation.selfId || !isSameSession(client, session))
      return;
    sending.current = true;

    let result: EmergencyOutcome;
    try {
      await cancelEmergencyDeletion(requestId);
      result = { kind: "done", session };
    } catch (error) {
      const failure = readFailure(error, session);
      if ("session" in failure) result = failure;
      else if ("message" in failure)
        result = { kind: "error", message: failure.message, session };
      else result = { kind: "check", session };
    } finally {
      sending.current = false;
    }
    if (!isSameSession(client, session)) return;
    const current = store.isVisible(openId);
    const outcome =
      current || result.kind === "dismiss"
        ? result
        : { kind: "check" as const, session };
    const recheck = moderation.reportEmergencyOutcome(
      target,
      "cancel",
      outcome,
    );
    store.expireEmergency(target.messageId);
    if (result.kind === "dismiss") return;
    if (recheck !== undefined) recheck();
    else void refreshChangeRequestMarks(client, target.roomId);
  };
}
