import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { unreadKeys } from "../api/query-keys";
import { fetchUnreadRoomSummaries } from "../api/unread-api";
import { pollIntervalUnlessDenied } from "../polling";
import {
  nextRoomRowsFetchSeq,
  roomRowsVisibility,
  visibleRoomRows,
} from "../room-row-visibility";

export function useUnreadRoomSummaries() {
  const client = useQueryClient();
  const visibility = roomRowsVisibility(client);
  useSyncExternalStore(visibility.subscribe, visibility.getVersion);
  const { data, isPending, isError } = useQuery({
    queryKey: unreadKeys.rooms,
    queryFn: async () => {
      const fetchSeq = nextRoomRowsFetchSeq(client);
      return { rooms: await fetchUnreadRoomSummaries(), fetchSeq };
    },
    retry: false,
    refetchInterval: (query) => pollIntervalUnlessDenied(query.state.error),
  });
  const rooms =
    data === undefined || isError
      ? []
      : visibleRoomRows(data.rooms, data.fetchSeq, visibility.hidden);
  return { rooms, isPending, isError };
}
