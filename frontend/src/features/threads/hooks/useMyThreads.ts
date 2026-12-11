// 自分が関わるスレッドの一覧（S-35）。カーソルで続きを取り、2秒ごとに、読み込み済みのすべてのページを先頭から取り直す（未読の件数・並びの変化が再読み込みなしで反映される）。
// 読み込むのは先頭から THREAD_LIST_MAX_PAGES ページまで。maxPages で古いページを捨てない：捨てると、取り直しが途中のカーソルから始まり、
// 返信で先頭へ動いたスレッドが表示から抜ける。取り直しの通信は、読み込み済みのページ数で頭打ちになる。
// 一覧は画面を離れたら捨てる（開き直したら先頭から）。
import {
  useInfiniteQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { discardOnReadFailure } from "../../../lib/query-write-guard";
import { discardOnListDenial, forgetListRows } from "../../messages";
import { pollIntervalUnlessDenied } from "../../unread";
import { threadKeys } from "../api/query-keys";
import {
  fetchMyThreads,
  type ThreadItem,
  type ThreadPage,
} from "../api/thread-api";

/** 1ページの件数。サーバーの既定（limit を付けない） */
const THREAD_LIST_PAGE_SIZE = 20;
/** 一覧に読み込むページ数の上限 */
export const THREAD_LIST_MAX_PAGES = 5;
/** 一覧に出す件数の上限（案内の文に使う） */
export const THREAD_LIST_MAX_ITEMS =
  THREAD_LIST_PAGE_SIZE * THREAD_LIST_MAX_PAGES;

export function useMyThreads() {
  const client = useQueryClient();
  return useInfiniteQuery({
    queryKey: threadKeys.list,
    queryFn: ({ pageParam, signal }) =>
      discardOnListDenial(client, threadKeys.list, signal, () =>
        discardOnReadFailure(
          client,
          threadKeys.list,
          signal,
          () => fetchMyThreads(pageParam),
          client.getQueryState(threadKeys.list)?.fetchMeta?.fetchMore
            ?.direction !== "forward",
        ),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last, pages) =>
      pages.length >= THREAD_LIST_MAX_PAGES
        ? undefined
        : (last.nextCursor ?? undefined),
    retry: false,
    gcTime: 0,
    refetchInterval: (query) => pollIntervalUnlessDenied(query.state.error),
  });
}

export function forgetThreadListRows(
  client: QueryClient,
  target: { roomId: string } | { parentMessageId: string },
): void {
  forgetListRows<ThreadItem, ThreadPage>(
    client,
    threadKeys.list,
    (item) =>
      // 案件の行は残す。先に除くと、一覧の取得で資格の喪失を確かめる処理（知らせ・下書きの消去。#339・C-207）が働かない
      item.caseId === null &&
      ("roomId" in target
        ? item.room.id === target.roomId
        : item.parent.id === target.parentMessageId),
  );
  void client.invalidateQueries({ queryKey: threadKeys.all });
}
