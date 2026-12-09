import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import { createEmergencyDeletion } from "../api/emergency-deletion-api";
import {
  readFailure,
  type AnnouncementSubmission,
} from "./announcement-outcome";
import { refreshChangeRequestMarks } from "./refresh-change-request-marks";
import { captureSession, isSameSession } from "./replace-message-reactions";
import type { AnnouncementActionTarget } from "./useAnnouncementModeration";

export function useCreateEmergencyDeletionRequest() {
  const client = useQueryClient();
  const alive = useRef(false);
  const sending = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  return async (
    target: AnnouncementActionTarget,
    reason: string,
  ): Promise<AnnouncementSubmission> => {
    const session = captureSession(client);
    const isCurrent = () => alive.current && isSameSession(client, session);
    if (sending.current || !isCurrent()) return { kind: "notSent" };
    sending.current = true;
    try {
      await createEmergencyDeletion(target.messageId, reason);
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
