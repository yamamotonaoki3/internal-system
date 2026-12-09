import { useQuery } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import type { ChangeRequestKind } from "../../../../../shared/announcement-rules";
import { fetchRoomChangeRequestMarks } from "../api/change-request-api";
import { changeRequestKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";
import type {
  ChangeRequestDetailStore,
  ChangeRequestSurface,
  Marks,
} from "./change-request-detail-store";

async function readAllMarks(
  roomId: string,
  signal: AbortSignal,
): Promise<Marks> {
  const grouped = new Map<string, ChangeRequestKind[]>();
  const followed = new Set<string>();
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const page = await fetchRoomChangeRequestMarks(roomId, cursor, { signal });
    for (const { messageId, kind } of page.items) {
      const kinds = grouped.get(messageId);
      if (kinds === undefined) grouped.set(messageId, [kind]);
      else if (!kinds.includes(kind)) kinds.push(kind);
    }
    cursor = page.nextCursor;
    if (cursor !== null) {
      if (followed.has(cursor)) throw new Error("依頼の印の続きが進みません");
      followed.add(cursor);
    }
  } while (cursor !== null);
  return grouped;
}

export function deniedStatus(error: unknown): 403 | 404 | undefined {
  return isApiError(error) && (error.status === 403 || error.status === 404)
    ? error.status
    : undefined;
}

export function useRoomChangeRequests(roomId: string, enabled: boolean) {
  return useQuery({
    queryKey: changeRequestKeys.marks(roomId),
    enabled,
    queryFn: ({ signal }) => readAllMarks(roomId, signal),
    staleTime: 0,
    retry: false,
    refetchInterval: ({ state }) =>
      deniedStatus(state.error) === undefined && (state.data?.size ?? 0) > 0
        ? 30_000
        : false,
  });
}

type RoomChangeRequests = {
  roomId: string;
  store: ChangeRequestDetailStore;
  marks: ReturnType<typeof useRoomChangeRequests>;
  kindsOf: (messageId: string) => readonly ChangeRequestKind[];
};

export const RoomChangeRequestsContext =
  createContext<RoomChangeRequests | null>(null);
export const ChangeRequestSurfaceContext =
  createContext<ChangeRequestSurface>("room");

export function useRoomChangeRequestContext(): RoomChangeRequests | null {
  return useContext(RoomChangeRequestsContext);
}
