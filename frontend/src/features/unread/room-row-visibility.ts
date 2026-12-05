import type { QueryClient } from "@tanstack/react-query";
import type { UnreadRoomSummary } from "./api/unread-api";

export type UnreadRoomRows = {
  rooms: readonly UnreadRoomSummary[];
  fetchSeq: number;
};

function createRoomRowsVisibility() {
  let fetchSeq = 0;
  let version = 0;
  const hidden = new Map<string, number>();
  const listeners = new Set<() => void>();

  return {
    hidden: hidden as ReadonlyMap<string, number>,
    nextFetch() {
      fetchSeq += 1;
      return fetchSeq;
    },
    hide(roomId: string) {
      const hiddenAt = fetchSeq;
      hidden.set(roomId, hiddenAt);
      version += 1;
      for (const listener of listeners) listener();
      return hiddenAt;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getVersion: () => version,
  };
}

const visibilityByClient = new WeakMap<
  QueryClient,
  ReturnType<typeof createRoomRowsVisibility>
>();

export function roomRowsVisibility(queryClient: QueryClient) {
  const existing = visibilityByClient.get(queryClient);
  if (existing !== undefined) return existing;
  const visibility = createRoomRowsVisibility();
  visibilityByClient.set(queryClient, visibility);
  return visibility;
}

export function nextRoomRowsFetchSeq(queryClient: QueryClient) {
  return roomRowsVisibility(queryClient).nextFetch();
}

export function hideRoomRows(queryClient: QueryClient, roomId: string) {
  return roomRowsVisibility(queryClient).hide(roomId);
}

export function caseVisibilityKey(caseId: string): string {
  return `case:${caseId}`;
}

/** 取り消しが間に合わず書き戻された応答も、取得開始の番号で描画から除く */
export function visibleRoomRows(
  rooms: readonly UnreadRoomSummary[],
  fetchSeq: number,
  hidden: ReadonlyMap<string, number>,
): readonly UnreadRoomSummary[] {
  if (hidden.size === 0) return rooms;
  return rooms.filter(({ roomId, caseId }) => {
    const roomHiddenAt = hidden.get(roomId) ?? -1;
    const caseHiddenAt =
      caseId === null ? -1 : (hidden.get(caseVisibilityKey(caseId)) ?? -1);
    return fetchSeq > Math.max(roomHiddenAt, caseHiddenAt);
  });
}
