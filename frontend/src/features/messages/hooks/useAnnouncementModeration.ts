import { createContext, useContext } from "react";
import type { AnnouncementTarget } from "./announcement-cache";
import type { ChangeRequestKind } from "../../../../../shared/announcement-rules";

export type AnnouncementActionTarget = AnnouncementTarget & {
  authorName: string;
};

export type AnnouncementModeration = {
  selfId: string;
  role: "admin" | "owner";
  openDelete: (target: AnnouncementActionTarget) => void;
  openChangeRequest: (
    target: AnnouncementActionTarget,
    kind: ChangeRequestKind,
  ) => void;
};

export const AnnouncementModerationContext =
  createContext<AnnouncementModeration | null>(null);

export function useAnnouncementModeration(): AnnouncementModeration | null {
  return useContext(AnnouncementModerationContext);
}
