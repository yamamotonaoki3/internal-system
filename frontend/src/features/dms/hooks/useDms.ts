// DM の一覧（カーソルで続きを取る）。開いたとき・フォーカスしたときに取り直す。
import {
  useInfiniteQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { discardOnListDenial, forgetListRows } from "../../messages";
import { fetchDms, type DmListItem, type DmPage } from "../api/dm-api";
import { dmKeys } from "../api/query-keys";

export function useDms() {
  const client = useQueryClient();
  return useInfiniteQuery({
    queryKey: dmKeys.list,
    queryFn: ({ pageParam, signal }) =>
      discardOnListDenial(client, dmKeys.list, signal, () =>
        fetchDms(pageParam),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
}

export function forgetDmListRow(client: QueryClient, roomId: string): void {
  forgetListRows<DmListItem, DmPage>(
    client,
    dmKeys.list,
    (item) => item.roomId === roomId,
  );
  void client.invalidateQueries({ queryKey: dmKeys.list });
}

/** ページをまたいで重なった DM（最終活動順のカーソルで起こりうる）を、roomId で1つにまとめる */
export function uniqueDms(
  pages: readonly { items: readonly DmListItem[] }[] | undefined,
): DmListItem[] {
  const seen = new Set<string>();
  const result: DmListItem[] = [];
  for (const item of pages?.flatMap((page) => page.items) ?? []) {
    if (seen.has(item.roomId)) continue;
    seen.add(item.roomId);
    result.push(item);
  }
  return result;
}
