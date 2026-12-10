import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { isReadDenial } from "../../../lib/read-failure";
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
): boolean {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe((event) => {
        if (
          event.query ===
            cache.find({ queryKey: channelKeys.detail(roomId), exact: true }) ||
          event.query ===
            cache.find({ queryKey: messageKeys.room(roomId), exact: true })
        )
          notify();
      }),
    [cache, roomId],
  );
  const readDenied = useSyncExternalStore(subscribe, () => {
    const detail = client.getQueryState(channelKeys.detail(roomId));
    // 初めて開いたときのエラーは、詳細を開けない理由としてその場に出す。
    return (
      detail?.data !== undefined &&
      (isReadDenial(detail.error) ||
        isReadDenial(client.getQueryState(messageKeys.room(roomId))?.error))
    );
  });
  const [denied, setDenied] = useState(false);
  // 購読者の描画を待たずに中身を外す。キャッシュを取り除いた後も拒否は維持する。
  if (readDenied && !denied) setDenied(true);
  useLayoutEffect(() => {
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
  return denied;
}
