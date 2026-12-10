import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { REPLY_BLOCKED_REASONS } from "../../../../../shared/message-rules";
import type { RoomMessage } from "../api/message-api";
import { messageKeys } from "../api/query-keys";
import {
  isSameSession,
  type SessionSnapshot,
} from "./replace-message-reactions";
import type { ThreadRepliesData } from "./useThreadReplies";
import { confirmChangeRequestTargetDeleted } from "./change-request-detail-store";
import { refreshChangeRequestMarks } from "./refresh-change-request-marks";

export type AnnouncementTarget = {
  messageId: string;
  roomId: string;
  parentMessageId: string | null;
};

function updateExistingData<T>(
  client: QueryClient,
  key: QueryKey,
  session: SessionSnapshot,
  update: (current: T) => T,
): boolean {
  const query = client.getQueryCache().find<T>({ queryKey: key, exact: true });
  if (query === undefined || !isSameSession(client, session)) return false;
  const { data, status, dataUpdateCount } = query.state;
  if (data === undefined) return false;
  const updated = update(data);
  if (updated === data) return false;
  // 定期取得の失敗は、削除された行だけを書き替えても解消しない。
  if (status === "error")
    query.setState({ data: updated, dataUpdateCount: dataUpdateCount + 1 });
  else client.setQueryData<T>(key, updated);
  return true;
}

export async function replaceMessageForSession(
  client: QueryClient,
  target: AnnouncementTarget,
  session: SessionSnapshot,
  replace: (message: RoomMessage) => RoomMessage,
  replyBlockedReason?: ThreadRepliesData["replyBlockedReason"],
): Promise<boolean> {
  if (!isSameSession(client, session)) return false;
  const threadKey = messageKeys.thread(
    target.parentMessageId ?? target.messageId,
  );
  const updateMessages = (messages: RoomMessage[]) => {
    const index = messages.findIndex(
      (message) => message.id === target.messageId,
    );
    if (index === -1) return messages;
    const message = messages[index];
    return messages.with(index, replace(message));
  };
  const roomKey = messageKeys.room(target.roomId);
  await Promise.all([
    client.cancelQueries({ queryKey: threadKey }),
    ...(target.parentMessageId === null
      ? [client.cancelQueries({ queryKey: roomKey })]
      : []),
  ]);
  const updatedRoom =
    target.parentMessageId === null &&
    updateExistingData<RoomMessage[]>(client, roomKey, session, updateMessages);
  const updatedThread = updateExistingData<ThreadRepliesData>(
    client,
    threadKey,
    session,
    (thread) => {
      if (target.parentMessageId !== null) {
        const replies = updateMessages(thread.replies);
        return replies === thread.replies ? thread : { ...thread, replies };
      }
      if (thread.parent.id !== target.messageId) return thread;
      return {
        ...thread,
        parent: replace(thread.parent),
        replyBlockedReason:
          replyBlockedReason === undefined
            ? thread.replyBlockedReason
            : replyBlockedReason,
      };
    },
  );
  return updatedRoom || updatedThread;
}

export function markThreadParentDeletedForSession(
  client: QueryClient,
  target: AnnouncementTarget,
  session: SessionSnapshot,
): Promise<boolean> {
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

export async function confirmAnnouncementMessageDeleted(
  client: QueryClient,
  target: AnnouncementTarget,
  session: SessionSnapshot,
): Promise<void> {
  if (!isSameSession(client, session)) return;
  confirmChangeRequestTargetDeleted(client, target.roomId, target.messageId);
  if (target.parentMessageId === null)
    await markThreadParentDeletedForSession(client, target, session);
  else
    await replaceMessageForSession(
      client,
      target,
      session,
      toDeletedAnnouncementMessage,
    );
  if (isSameSession(client, session))
    void refreshChangeRequestMarks(client, target.roomId);
}
