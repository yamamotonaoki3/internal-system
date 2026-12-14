// 書き込みの変数（名前・理由など）を MutationCache から除く（#154 の部署の片付けを一般化。#506）。
// 送信中のものは、成功・失敗に伴う処理が終わってから除く。
// 通信の復帰を待つ未発行のものは、待たずに除く（除いた書き込みは再開されないので送らない）。
import type {
  Mutation,
  MutationFilters,
  QueryClient,
} from "@tanstack/react-query";

/** まだ一度も送っていないまま、通信の復帰を待っている */
const isUnsent = ({ state }: Mutation<unknown, Error, unknown, unknown>) =>
  state.isPaused && state.failureCount === 0;

export function discardMutations(
  queryClient: QueryClient,
  filters: MutationFilters,
) {
  const cache = queryClient.getMutationCache();
  const mutations = cache.findAll(filters);
  const pending = new Set(
    mutations.filter(
      (mutation) => mutation.state.status === "pending" && !isUnsent(mutation),
    ),
  );
  for (const mutation of mutations) {
    if (!pending.has(mutation)) cache.remove(mutation);
  }
  if (pending.size === 0) return;

  const stop = cache.subscribe((event) => {
    if (event.type !== "updated" && event.type !== "removed") return;
    if (!pending.has(event.mutation)) return;
    if (event.type === "updated" && event.mutation.state.status === "pending")
      return;
    pending.delete(event.mutation);
    if (pending.size === 0) stop();
    if (event.type === "updated") cache.remove(event.mutation);
  });
}
