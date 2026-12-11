import {
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { discardDataOfFailedQuery } from "../../../lib/query-write-guard";
import { isReadDenial } from "../../../lib/read-failure";
import type { RoomMessage } from "../api/message-api";
import {
  changeRequestKeys,
  emergencyDeletionDetailKeys,
  messageKeys,
} from "../api/query-keys";
import type { ThreadRepliesData } from "./useThreadReplies";

export function forgetRoomMessages(
  client: QueryClient,
  roomId: string,
  openParentId: string | null,
): void {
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
    roomKey,
    messageKeys.roomMentionCandidates(roomId),
    changeRequestKeys.room(roomId),
    changeRequestKeys.details(roomId),
    emergencyDeletionDetailKeys.details(roomId),
    ...Array.from(parentIds, messageKeys.thread),
  ];
  for (const queryKey of keys) {
    void client.cancelQueries({ queryKey });
    client.removeQueries({ queryKey });
  }
}

/** 詳細と本文の子が別々に描画されても、拒否は画面全体に同期で反映する。 */
export function useRoomReadDenial(
  detailKey: QueryKey,
  roomId: string,
  onDenial: () => void,
): unknown {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const getDenial = useCallback(() => {
    const detail = client.getQueryState(detailKey);
    if (detail?.data === undefined) return null;
    if (isReadDenial(detail.error)) return detail.error;
    const roomError = client.getQueryState(messageKeys.room(roomId))?.error;
    return isReadDenial(roomError) ? roomError : null;
  }, [client, detailKey, roomId]);
  const subscribe = useCallback(
    (notify: () => void) => {
      let last = getDenial();
      return cache.subscribe((event) => {
        if (
          event.query !== cache.find({ queryKey: detailKey, exact: true }) &&
          event.query !==
            cache.find({ queryKey: messageKeys.room(roomId), exact: true })
        )
          return;
        const denial = getDenial();
        if (denial === last) return;
        last = denial;
        if (denial !== null) onDenial();
        notify();
      });
    },
    [cache, detailKey, getDenial, onDenial, roomId],
  );
  return useSyncExternalStore(subscribe, getDenial);
}

/** 一覧の通常取得とページ送りの拒否で、取得済みのページを同期で捨てる。 */
export async function discardOnListDenial<T>(
  client: QueryClient,
  queryKey: QueryKey,
  signal: AbortSignal,
  read: () => Promise<T>,
): Promise<T> {
  const query = client
    .getQueryCache()
    .find<unknown, unknown>({ queryKey, exact: true });
  try {
    return await read();
  } catch (error) {
    if (query?.state.data !== undefined && isReadDenial(error))
      discardDataOfFailedQuery(client, queryKey, { query, error, signal });
    throw error;
  }
}

/** 拒否された行を除き、消す前に始まった取得が行を戻さないようにする。 */
export function forgetListRows<Item, Page extends { items: Item[] }>(
  client: QueryClient,
  queryKey: QueryKey,
  remove: (item: Item) => boolean,
): void {
  const filter = { queryKey, exact: true };
  void client.cancelQueries(filter);
  const query = client.getQueryCache().find<InfiniteData<Page>>(filter);
  const data = query?.state.data;
  if (data === undefined) return;
  // #431 の例外。確定した拒否の行だけを消し、取得の成否や時刻を変えない。
  query?.setState({
    data: {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: page.items.filter((item) => !remove(item)),
      })),
    },
  });
}

/** QueryObserver の通知より先に別の部品が描画されても、片付け済みの一覧を使う。 */
export function useCachedListData<Page>(
  queryKey: QueryKey,
): InfiniteData<Page> | undefined {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe((event) => {
        // 中身が変わる通知だけを受ける。ほかの通知（問い合わせの作成や購読する側の準備）は useQuery の描画の途中にも届き、
        // そこで知らせると別の部品の状態を描画中に変えてしまう。
        if (
          event.type === "removed" ||
          (event.type === "updated" &&
            event.query === cache.find({ queryKey, exact: true }))
        )
          notify();
      }),
    [cache, queryKey],
  );
  return useSyncExternalStore(subscribe, () =>
    client.getQueryData<InfiniteData<Page>>(queryKey),
  );
}
