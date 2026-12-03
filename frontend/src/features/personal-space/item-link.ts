import type { PersonalDestination } from "../../../../shared/personal-space-rules";

export function personalItemLink(destination: PersonalDestination): string {
  if ("channelId" in destination) return `/channels/${destination.channelId}`;
  if ("caseId" in destination) return `/cases/${destination.caseId}`;
  if (!("messageId" in destination)) return `/dms/${destination.roomId}`;

  const { roomId, roomKind, messageId, parentMessageId } = destination;
  const params = new URLSearchParams({
    thread: parentMessageId ?? messageId,
    focus: messageId,
  });
  if ("attachmentId" in destination)
    params.set("file", destination.attachmentId);
  return `/${roomKind === "direct" ? "dms" : "channels"}/${roomId}?${params}`;
}
