import type { PersonalDestination } from "../../../../shared/personal-space-rules";

type ItemDestination = Exclude<PersonalDestination, { messageId: string }>;

export function personalItemLink(destination: ItemDestination): string {
  if ("channelId" in destination) return `/channels/${destination.channelId}`;
  if ("caseId" in destination) return `/cases/${destination.caseId}`;
  return `/dms/${destination.roomId}`;
}
