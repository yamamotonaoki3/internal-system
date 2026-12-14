// S-38 の一覧は利用者ごとにキャッシュし、画面を開き直すたびに現在の閲覧資格で取り直す。
import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSession, useSignedInUserId } from "../../auth";
import {
  fetchArchivedChannels,
  type ArchivedChannelPage,
} from "../api/channel-api";
import { channelKeys } from "../api/query-keys";

export function useArchivedChannels() {
  // 利用者の ID はセッションのキャッシュから読むため、セッションを取得しておく
  useSession();
  const userId = useSignedInUserId();
  const client = useQueryClient();
  const queryKey = channelKeys.archived(userId ?? "");
  const channels = useInfiniteQuery({
    queryKey,
    enabled: userId !== undefined,
    // 取り直しで捨てた取得の通信も中止する（遅れた 401 などを共通の処理が受けないように）。
    queryFn: ({ pageParam, signal }) =>
      fetchArchivedChannels(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchOnMount: "always",
    retry: false,
  });
  const [reloaded, setReloaded] = useState(false);
  // 一覧の失敗は、描画の状態ではなくキャッシュの出来事で数える。失敗と回復が同じ描画に
  // まとまると、画面には成功だけが届き、失敗の前に確かめた名前が残るため（C-240）。
  const [listFailures, setListFailures] = useState(0);
  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "error") return;
        const list = channelKeys.archived(userId ?? "");
        if (
          event.query ===
          client.getQueryCache().find({ queryKey: list, exact: true })
        )
          setListFailures((count) => count + 1);
      }),
    [client, userId],
  );
  return {
    channels,
    listFailures,
    // この画面を開いた後の取得で得た行か。リセットの後の行は取り直したものだけだが、
    // TanStack Query の取得の回数もリセットされ isFetchedAfterMount が真にならないことがある。
    isConfirmedSinceMount: channels.isFetchedAfterMount || reloaded,
    // 操作を送った後に起きた一覧の失敗と対象の消失を、描画を待たずにキャッシュから読む
    // （応答の処理は、再描画より先に動くことがある）。
    watchLoss: (channelId: string, right: "canRestore" | "canPurge") => {
      const failures = () =>
        client.getQueryState(queryKey)?.errorUpdateCount ?? 0;
      const failuresBefore = failures();
      return {
        failed: () => failures() !== failuresBefore,
        rowLost: () =>
          !client
            .getQueryData<InfiniteData<ArchivedChannelPage>>(queryKey)
            ?.pages.some((page) =>
              page.items.some((item) => item.id === channelId && item[right]),
            ),
      };
    },
    // この利用者の旧ページと取得を破棄してから、先頭を取り直す。
    reloadFromFirstPage: () => {
      const reset = client.resetQueries({ queryKey, exact: true });
      setReloaded(true);
      return reset;
    },
  };
}
