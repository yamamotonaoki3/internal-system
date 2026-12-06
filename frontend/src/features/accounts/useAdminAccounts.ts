import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { fetchAdminAccounts, type AccountListFilter } from "./account-api";
import { accountKeys } from "./query-keys";

export function useAdminAccounts(filter: AccountListFilter) {
  const client = useQueryClient();
  const accounts = useInfiniteQuery({
    queryKey: accountKeys.listOf(filter),
    queryFn: ({ pageParam, signal }) =>
      fetchAdminAccounts(filter, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
    gcTime: 0,
  });

  useEffect(
    () => () => {
      // 監視先の切り替えが済んだ後に、この条件を使う画面が残っていないか確かめる。
      queueMicrotask(() => {
        const previous = { queryKey: accountKeys.listOf(filter), exact: true };
        if (client.getQueryCache().find(previous)?.getObserversCount() === 0) {
          void client.cancelQueries(previous);
          client.removeQueries(previous);
        }
      });
    },
    [client, filter],
  );

  return accounts;
}
