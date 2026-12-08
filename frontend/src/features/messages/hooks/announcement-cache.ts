import type { QueryClient } from "@tanstack/react-query";
import { REPLY_BLOCKED_REASONS } from "../../../../../shared/message-rules";
import { setQueryDataUnlessBlocked } from "../../../lib/query-write-guard";
import type { RoomMessage } from "../api/message-api";
import { messageKeys } from "../api/query-keys";
import {
  isSameSession,
  type SessionSnapshot,
} from "./replace-message-reactions";
import type { ThreadRepliesData } from "./useThreadReplies";

export type AnnouncementTarget = {
  messageId: string;
  roomId: string;
  parentMessageId: string | null;
};

export async function replaceMessageForSession(
  client: QueryClient,
  target: AnnouncementTarget,
  session: SessionSnapshot,
  replace: (message: RoomMessage) => RoomMessage,
  replyBlockedReason?: ThreadRepliesData["replyBlockedReason"],
): Promise<void> {
  if (!isSameSession(client, session)) return;
  const threadKey = messageKeys.thread(
    target.parentMessageId ?? target.messageId,
  );
  const updateMessages = (messages: RoomMessage[]) =>
    messages.map((message) =>
      message.id === target.messageId ? replace(message) : message,
    );
  const roomKey = messageKeys.room(target.roomId);
  await Promise.all([
    client.cancelQueries({ queryKey: threadKey }),
    ...(target.parentMessageId === null
      ? [client.cancelQueries({ queryKey: roomKey })]
      : []),
  ]);
  if (target.parentMessageId === null) {
    setQueryDataUnlessBlocked<RoomMessage[]>(
      client,
      roomKey,
      (messages) =>
        messages === undefined || !isSameSession(client, session)
          ? undefined
          : updateMessages(messages),
      { blockWhileFetching: false },
    );
  }
  setQueryDataUnlessBlocked<ThreadRepliesData>(
    client,
    threadKey,
    (thread) => {
      if (thread === undefined || !isSameSession(client, session))
        return undefined;
      if (target.parentMessageId !== null)
        return { ...thread, replies: updateMessages(thread.replies) };
      return {
        ...thread,
        parent: replace(thread.parent),
        replyBlockedReason:
          replyBlockedReason === undefined
            ? thread.replyBlockedReason
            : replyBlockedReason,
      };
    },
    { blockWhileFetching: false },
  );
}

export function markThreadParentDeletedForSession(
  client: QueryClient,
  target: AnnouncementTarget,
  session: SessionSnapshot,
): Promise<void> {
  return replaceMessageForSession(
    client,
    target,
    session,
    toDeletedAnnouncementMessage,
    REPLY_BLOCKED_REASONS.deletedParent,
  );
}

export function toDeletedAnnouncementMessage(
  message: RoomMessage,
): RoomMessage {
  return {
    ...message,
    deleted: true,
    body: null,
    editedAt: null,
    mentions: [],
    reactions: [],
    attachments: [],
  };
}
