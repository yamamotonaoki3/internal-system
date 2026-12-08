import type { QueryClient } from "@tanstack/react-query";
import {
  fetchLatestReplies,
  fetchOlderReplies,
  type RoomMessage,
} from "../api/message-api";
import {
  replaceMessageForSession,
  type AnnouncementTarget,
} from "./announcement-cache";
import {
  isSameSession,
  type SessionSnapshot,
} from "./replace-message-reactions";

const CHECK_PAGE_LIMIT = 20;

export async function refetchTargetMessage(
  client: QueryClient,
  target: AnnouncementTarget,
  session: SessionSnapshot,
  signal: AbortSignal,
): Promise<RoomMessage | null> {
  const isCurrent = () => !signal.aborted && isSameSession(client, session);
  if (!isCurrent()) return null;

  const parentId = target.parentMessageId ?? target.messageId;
  const options = { signal, readFailureMode: "immediate" } as const;
  const latest = await fetchLatestReplies(parentId, options);
  if (
    !isCurrent() ||
    latest.parent.id !== parentId ||
    latest.parent.roomId !== target.roomId
  )
    return null;
  if (target.parentMessageId === null) {
    await replaceMessageForSession(
      client,
      target,
      session,
      () => latest.parent,
      latest.replyBlockedReason,
    );
    return latest.parent;
  }

  let items = latest.items;
  let cursor = latest.olderCursor;
  for (
    let pageNumber = 1;
    pageNumber <= CHECK_PAGE_LIMIT && isCurrent();
    pageNumber += 1
  ) {
    const found = items.find(
      (item) =>
        item.id === target.messageId &&
        item.roomId === target.roomId &&
        item.parentMessageId === parentId,
    );
    if (found !== undefined) {
      await replaceMessageForSession(client, target, session, () => found);
      return found;
    }
    if (cursor === null || pageNumber === CHECK_PAGE_LIMIT) return null;
    const older = await fetchOlderReplies(parentId, cursor, options);
    items = older.items;
    cursor = older.nextCursor;
  }
  return null;
}
