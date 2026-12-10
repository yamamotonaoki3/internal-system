// キャッシュへの手書きは取得エラーを成功に変える。進行中の取得を取り消しても、確定済みのエラーは別に確かめる必要がある。
// この判定は画面の表示を守る。閲覧・操作の認可はサーバーで行う。
import {
  useQueryClient,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { isTransientReadFailure } from "./read-failure";

export type QueryWriteBlock =
  | { reason: "missing" }
  | { reason: "error"; error: unknown }
  | { reason: "fetching" };

type QueryWriteOptions = { blockWhileFetching: boolean };

export function findQueryWriteBlock(
  queryClient: QueryClient,
  queryKey: QueryKey,
  options: QueryWriteOptions,
): QueryWriteBlock | null {
  const state = queryClient.getQueryState(queryKey);
  if (state === undefined) return { reason: "missing" };
  if (state.status === "error") return { reason: "error", error: state.error };
  if (options.blockWhileFetching && state.fetchStatus !== "idle")
    return { reason: "fetching" };
  return null;
}

export function setQueryDataUnlessBlocked<TData>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  updater: (previous: TData | undefined) => TData | undefined,
  options: QueryWriteOptions,
): QueryWriteBlock | null {
  const block = findQueryWriteBlock(queryClient, queryKey, options);
  if (block !== null) return block;
  queryClient.setQueryData<TData>(queryKey, updater);
  return null;
}

type ReadFailure = { error: unknown; updateCount: number };
type ReadQuery = Query<unknown, unknown>;

const readFailures = new WeakMap<ReadQuery, ReadFailure>();

export function discardDataOfFailedQuery(
  client: QueryClient,
  queryKey: QueryKey,
  failedRead?: { query: ReadQuery; error: unknown; signal: AbortSignal },
): boolean {
  const query = client
    .getQueryCache()
    .find<unknown, unknown>({ queryKey, exact: true });
  if (query === undefined) return false;
  if (failedRead === undefined) {
    if (query.state.status !== "error") return false;
  } else if (query !== failedRead.query || failedRead.signal.aborted) {
    return false;
  }

  const discard = { data: undefined, dataUpdatedAt: 0 };
  if (failedRead === undefined) {
    readFailures.set(query, {
      error: query.state.error,
      updateCount: query.state.errorUpdateCount,
    });
    if (query.state.data !== undefined) query.setState(discard);
  } else {
    const { error } = failedRead;
    const errorUpdateCount = query.state.errorUpdateCount + 1;
    readFailures.set(query, { error, updateCount: errorUpdateCount });
    // #431 の例外。先に復元なしで中止し、操作の取り消しが失敗の通知に重なっても旧データへ戻さない。
    void query.cancel({ revert: false, silent: true });
    query.setState({
      ...discard,
      error,
      errorUpdatedAt: Date.now(),
      errorUpdateCount,
      fetchFailureCount: query.state.fetchFailureCount + 1,
      fetchFailureReason: error,
      fetchStatus: "idle",
      isInvalidated: true,
      status: "error",
    });
  }
  return true;
}

/** 再試行しない取得で、エラー通知を受けてすぐ取り直しても前のデータを起点にさせない。 */
export async function discardOnReadFailure<T>(
  client: QueryClient,
  queryKey: QueryKey,
  signal: AbortSignal,
  read: () => Promise<T>,
  canDiscard: boolean,
): Promise<T> {
  const query = client
    .getQueryCache()
    .find<unknown, unknown>({ queryKey, exact: true });
  try {
    return await read();
  } catch (error) {
    if (
      canDiscard &&
      query?.options.retry === false &&
      isTransientReadFailure(error)
    )
      discardDataOfFailedQuery(client, queryKey, { query, error, signal });
    throw error;
  }
}

function discardedReadError(query: ReadQuery): unknown {
  if (query.state.status === "success") return null;
  const failure = readFailures.get(query);
  return failure?.updateCount === query.state.errorUpdateCount
    ? failure.error
    : null;
}

/** 一覧以外の描画が先に確定しても、破棄した本文を残さないよう失敗を同期で受ける。 */
export function useDisplayReadError(
  queryKey: QueryKey,
  error: unknown,
): unknown {
  const cache = useQueryClient().getQueryCache();
  const query = cache.find<unknown, unknown>({ queryKey, exact: true });
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe((event) => {
        if (event.query === query) notify();
      }),
    [cache, query],
  );
  const discarded = useSyncExternalStore(subscribe, () =>
    query !== undefined && cache.get(query.queryHash) === query
      ? discardedReadError(query)
      : null,
  );
  // 取り直しで pending に戻った間も、直前の失敗の案内を保つ。
  return discarded ?? error ?? null;
}

/** 読み足しがキャッシュの消去、または問い合わせの作り直しをまたいだかを確かめる。 */
export function trackReadGeneration(
  client: QueryClient,
  queryKey: QueryKey,
): () => boolean {
  const cache = client.getQueryCache();
  const filter = { queryKey, exact: true };
  const query = cache.find<unknown, unknown>(filter);
  if (query === undefined) return () => false;
  const generation = readFailures.get(query);
  return () =>
    cache.find<unknown, unknown>(filter) === query &&
    readFailures.get(query) === generation;
}
