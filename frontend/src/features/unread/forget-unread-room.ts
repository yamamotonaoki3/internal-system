import type { QueryClient } from "@tanstack/react-query";
import { setQueryDataUnlessBlocked } from "../../lib/query-write-guard";
import { unreadKeys } from "./api/query-keys";
import {
  caseVisibilityKey,
  hideRoomRows,
  visibleRoomRows,
  type UnreadRoomRows,
} from "./room-row-visibility";

export function removeHiddenRoom(key: string, hiddenAt: number) {
  const hidden = new Map([[key, hiddenAt]]);
  return (previous: UnreadRoomRows | undefined): UnreadRoomRows | undefined => {
    if (previous === undefined || previous.fetchSeq > hiddenAt)
      return undefined;
    const rooms = visibleRoomRows(previous.rooms, previous.fetchSeq, hidden);
    if (rooms.length === previous.rooms.length) return undefined;
    return { rooms, fetchSeq: previous.fetchSeq };
  };
}

export function forgetUnreadRoomRow(
  queryClient: QueryClient,
  roomId: string,
): Promise<void> {
  return forgetRow(queryClient, roomId);
}

export function forgetUnreadCaseRows(
  queryClient: QueryClient,
  caseId: string,
): Promise<void> {
  return forgetRow(queryClient, caseVisibilityKey(caseId));
}

function forgetRow(queryClient: QueryClient, key: string): Promise<void> {
  const hiddenAt = hideRoomRows(queryClient, key);
  const cancelled = queryClient.cancelQueries({
    queryKey: unreadKeys.rooms,
    exact: true,
  });
  const remove = () => {
    setQueryDataUnlessBlocked(
      queryClient,
      unreadKeys.rooms,
      removeHiddenRoom(key, hiddenAt),
      {
        blockWhileFetching: false,
      },
    );
  };
  remove();
  // 成功が確定済みなら取り消せず、古い応答が同期の除去の後に書かれうる。
  return cancelled.then(remove);
}
