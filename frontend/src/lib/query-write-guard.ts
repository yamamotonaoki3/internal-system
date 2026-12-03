// キャッシュへの手書きは取得エラーを成功に変える。進行中の取得を取り消しても、確定済みのエラーは別に確かめる必要がある。
// この判定は画面の表示を守る。閲覧・操作の認可はサーバーで行う。
import type { QueryClient, QueryKey } from "@tanstack/react-query";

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
