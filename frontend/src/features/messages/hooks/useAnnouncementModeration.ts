import { createContext, useContext } from "react";
import type { AnnouncementTarget } from "./announcement-cache";
import type { ChangeRequestKind } from "../../../../../shared/announcement-rules";
import type { AnnouncementOutcome } from "./announcement-outcome";
import type { SessionSnapshot } from "./replace-message-reactions";

export type AnnouncementActionTarget = AnnouncementTarget & {
  authorName: string;
};

export type AnnouncementModeration = {
  selfId: string;
  role: "admin" | "owner" | null;
  openDelete: (target: AnnouncementActionTarget) => void;
  openChangeRequest: (
    target: AnnouncementActionTarget,
    kind: ChangeRequestKind,
  ) => void;
  openEmergencyRequest: (target: AnnouncementActionTarget) => void;
  reportEmergencyOutcome: (
    target: AnnouncementActionTarget,
    operation: "create" | "cancel",
    result: EmergencyOutcome,
  ) => (() => void) | undefined;
};

export type EmergencyOutcome =
  | AnnouncementOutcome
  | { kind: "error"; session: SessionSnapshot; message: string };

export const AnnouncementModerationContext =
  createContext<AnnouncementModeration | null>(null);

export function useAnnouncementModeration(): AnnouncementModeration | null {
  return useContext(AnnouncementModerationContext);
}
