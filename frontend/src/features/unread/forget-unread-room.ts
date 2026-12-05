import type { QueryClient } from "@tanstack/react-query";
import { setQueryDataUnlessBlocked } from "../../lib/query-write-guard";
import { unreadKeys } from "./api/query-keys";
import { hideRoomRows, type UnreadRoomRows } from "./room-row-visibility";

export function removeHiddenRoom(roomId: string, hiddenAt: number) {
  return (previous: UnreadRoomRows | undefined): UnreadRoomRows | undefined => {
    if (previous === undefined || previous.fetchSeq > hiddenAt)
      return undefined;
    const rooms = previous.rooms.filter((room) => room.roomId !== roomId);
    if (rooms.length === previous.rooms.length) return undefined;
    return { rooms, fetchSeq: previous.fetchSeq };
  };
}

export function forgetUnreadRoomRow(
  queryClient: QueryClient,
  roomId: string,
): Promise<void> {
  const hiddenAt = hideRoomRows(queryClient, roomId);
  const cancelled = queryClient.cancelQueries({
    queryKey: unreadKeys.rooms,
    exact: true,
  });
  const remove = () => {
    setQueryDataUnlessBlocked(
      queryClient,
      unreadKeys.rooms,
      removeHiddenRoom(roomId, hiddenAt),
      {
        blockWhileFetching: false,
      },
    );
  };
  remove();
  // 成功が確定済みなら取り消せず、古い応答が同期の除去の後に書かれうる。
  return cancelled.then(remove);
}
