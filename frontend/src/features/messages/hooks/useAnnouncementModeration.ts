import { createContext, useContext } from "react";
import type { AnnouncementTarget } from "./announcement-cache";

export type AnnouncementActionTarget = AnnouncementTarget & {
  authorName: string;
};

type AnnouncementModeration = {
  selfId: string;
  openDelete: (target: AnnouncementActionTarget) => void;
};

export const AnnouncementModerationContext =
  createContext<AnnouncementModeration | null>(null);

export function useAnnouncementModeration(): AnnouncementModeration | null {
  return useContext(AnnouncementModerationContext);
}
