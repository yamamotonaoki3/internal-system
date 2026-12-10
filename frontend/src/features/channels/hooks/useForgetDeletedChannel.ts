import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  changeRequestKeys,
  emergencyDeletionDetailKeys,
  messageKeys,
  type RoomMessage,
  type ThreadRepliesData,
} from "../../messages";
import { channelKeys } from "../api/query-keys";

export function useForgetDeletedChannel(
  roomId: string,
  openParentId: string | null,
  denied: boolean,
) {
  const client = useQueryClient();
  useEffect(() => {
    if (!denied) return;
    const roomKey = messageKeys.room(roomId);
    const parentIds = new Set(
      client.getQueryData<RoomMessage[]>(roomKey)?.map(({ id }) => id),
    );
    if (openParentId !== null) {
      const thread = client.getQueryData<ThreadRepliesData>(
        messageKeys.thread(openParentId),
      );
      if (thread === undefined || thread.parent.roomId === roomId)
        parentIds.add(openParentId);
    }
    const keys = [
      channelKeys.detail(roomId),
      roomKey,
      messageKeys.roomMentionCandidates(roomId),
      changeRequestKeys.room(roomId),
      changeRequestKeys.details(roomId),
      emergencyDeletionDetailKeys.details(roomId),
      ...[...parentIds].map(messageKeys.thread),
    ];
    for (const queryKey of keys) {
      // 取得を中止してから破棄し、遅れて届いたデータを戻さない。
      void client.cancelQueries({ queryKey });
      client.removeQueries({ queryKey });
    }
  }, [client, denied, openParentId, roomId]);
}
