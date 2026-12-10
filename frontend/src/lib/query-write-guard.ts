// キャッシュへの手書きは取得エラーを成功に変える。進行中の取得を取り消しても、確定済みのエラーは別に確かめる必要がある。
// この判定は画面の表示を守る。閲覧・操作の認可はサーバーで行う。
import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";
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

const readFailures = new WeakMap<Query, ReadFailure>();

export function discardDataOfFailedQuery(
  client: QueryClient,
  queryKey: QueryKey,
  failedRead?: { query: Query; error: unknown; signal: AbortSignal },
): boolean {
  const query = client.getQueryCache().find({ queryKey, exact: true });
  if (query === undefined) return false;
  if (failedRead === undefined) {
    if (query.state.status !== "error") return false;
  } else if (query !== failedRead.query || failedRead.signal.aborted) {
    return false;
  }

  readFailures.set(query, {
    error: failedRead === undefined ? query.state.error : failedRead.error,
    updateCount:
      query.state.errorUpdateCount + (failedRead === undefined ? 0 : 1),
  });
  if (query.state.data !== undefined) {
    // #431 の例外。データだけを捨て、失敗の通知と状態の確定は Query に委ねる。
    query.setState({ data: undefined, dataUpdatedAt: 0 });
  }
  return true;
}

/** エラー通知の購読者がすぐ取り直しても、前のデータを起点にさせない。 */
export async function discardOnReadFailure<T>(
  client: QueryClient,
  queryKey: QueryKey,
  signal: AbortSignal,
  read: () => Promise<T>,
  canDiscard: boolean,
): Promise<T> {
  const query = client.getQueryCache().find({ queryKey, exact: true });
  try {
    return await read();
  } catch (error) {
    if (canDiscard && query !== undefined && isTransientReadFailure(error))
      discardDataOfFailedQuery(client, queryKey, { query, error, signal });
    throw error;
  }
}

/** 取り直しが pending に戻っても、直前の失敗の案内を表示する。 */
export function getDisplayReadError(
  client: QueryClient,
  queryKey: QueryKey,
  error: unknown,
): unknown {
  if (error != null) return error;
  const query = client.getQueryCache().find({ queryKey, exact: true });
  if (query?.state.status !== "pending") return null;
  const failure = readFailures.get(query);
  return failure?.updateCount === query.state.errorUpdateCount
    ? failure.error
    : null;
}

/** 読み足しがキャッシュの消去、または問い合わせの作り直しをまたいだかを確かめる。 */
export function trackReadGeneration(
  client: QueryClient,
  queryKey: QueryKey,
): () => boolean {
  const cache = client.getQueryCache();
  const filter = { queryKey, exact: true };
  const query = cache.find(filter);
  if (query === undefined) return () => false;
  const generation = readFailures.get(query);
  return () =>
    cache.find(filter) === query && readFailures.get(query) === generation;
}
