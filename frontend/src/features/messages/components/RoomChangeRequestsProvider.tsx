import {
  useQueryClient,
  type QueryCacheNotifyEvent,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useLayoutEffect, useMemo, type ReactNode } from "react";
import { changeRequestKeys, messageKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";
import {
  ChangeRequestDetailStore,
  type Marks,
} from "../hooks/change-request-detail-store";
import { refreshChangeRequestMarks } from "../hooks/refresh-change-request-marks";
import {
  RoomChangeRequestsContext,
  useRoomChangeRequests,
} from "../hooks/useRoomChangeRequests";

function deniedStatus(error: unknown): 403 | 404 | undefined {
  return isApiError(error) && (error.status === 403 || error.status === 404)
    ? error.status
    : undefined;
}

function keyMatches(key: QueryKey, expected: QueryKey) {
  return (
    key.length === expected.length &&
    expected.every((part, index) => part === key[index])
  );
}

function updateOpenDetail(
  client: QueryClient,
  store: ChangeRequestDetailStore,
  roomId: string,
  event: QueryCacheNotifyEvent,
): boolean {
  const key = event.query.queryKey;
  const [prefix, detailRoomId, messageId, openId] = key;
  if (
    key.length !== 4 ||
    prefix !== changeRequestKeys.details(roomId)[0] ||
    detailRoomId !== roomId ||
    typeof openId !== "number" ||
    typeof messageId !== "string"
  )
    return false;
  if (!store.isVisible(openId)) return true;
  if (event.type === "removed") store.close(openId);
  if (event.type !== "updated") return true;
  const current = client.getQueryCache().find({ queryKey: key, exact: true });
  if (current !== event.query) return true;
  if (event.action.type === "success") store.checkLoadedDetail(openId);
  if (event.action.type === "error") {
    const status = deniedStatus(event.action.error);
    if (status !== undefined) {
      store.deny(status === 404 ? { room: true } : { messageId });
      void refreshChangeRequestMarks(client, roomId);
    }
  }
  return true;
}

export function RoomChangeRequestsProvider({
  roomId,
  selfId,
  parentMessageId,
  children,
}: {
  roomId: string;
  selfId: string | undefined;
  parentMessageId: string | null;
  children: ReactNode;
}) {
  const client = useQueryClient();
  // 利用者の確定や変更で詳細を破棄し、開いているプロフィールカードなどの状態を保つ。
  const store = useMemo(
    () => new ChangeRequestDetailStore(client, roomId, selfId),
    [client, roomId, selfId],
  );
  const marks = useRoomChangeRequests(roomId, selfId !== undefined);

  useLayoutEffect(() => {
    const stopTracking = store.trackDeletions();
    return () => {
      stopTracking();
      store.disposeAll();
    };
  }, [store]);
  useLayoutEffect(() => {
    store.keepThread(parentMessageId);
    const cache = client.getQueryCache();
    const roomKey = messageKeys.room(roomId);
    const marksKey = changeRequestKeys.marks(roomId);
    const threadKey =
      parentMessageId === null ? null : messageKeys.thread(parentMessageId);
    store.setRoomDenied(
      deniedStatus(client.getQueryState(roomKey)?.error) !== undefined,
    );

    return cache.subscribe((event) => {
      if (updateOpenDetail(client, store, roomId, event)) return;
      if (event.type !== "updated") return;
      const { query, action } = event;
      if (keyMatches(query.queryKey, marksKey)) {
        if (action.type === "success")
          store.hideMissingMarks(client.getQueryData<Marks>(marksKey));
        if (action.type === "error") store.hideMissingMarks(undefined);
        return;
      }
      if (keyMatches(query.queryKey, roomKey)) {
        if (action.type === "success") store.setRoomDenied(false);
        if (
          action.type === "error" &&
          deniedStatus(action.error) !== undefined
        ) {
          store.setRoomDenied(true);
          void refreshChangeRequestMarks(client, roomId);
        }
        return;
      }
      if (
        parentMessageId !== null &&
        threadKey !== null &&
        action.type === "error" &&
        deniedStatus(action.error) === 404 &&
        keyMatches(query.queryKey, threadKey)
      ) {
        store.expireSurface(`thread:${parentMessageId}`);
      }
    });
  }, [client, parentMessageId, roomId, store]);

  return (
    <RoomChangeRequestsContext
      value={{
        roomId,
        store,
        marks,
        kindsOf: (messageId) =>
          selfId !== undefined && marks.status === "success"
            ? (marks.data.get(messageId) ?? [])
            : [],
      }}
    >
      {children}
    </RoomChangeRequestsContext>
  );
}
