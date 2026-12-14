// S-38 の一覧は利用者ごとにキャッシュし、画面を開き直すたびに現在の閲覧資格で取り直す。
import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useState } from "react";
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
  return {
    channels,
    // この画面を開いた後の取得で得た行か。リセットの後の行は取り直したものだけだが、
    // TanStack Query の取得の回数もリセットされ isFetchedAfterMount が真にならないことがある。
    isConfirmedSinceMount: channels.isFetchedAfterMount || reloaded,
    // 操作を送った後に起きた一覧の失敗と対象の消失を、描画を待たずにキャッシュから読む
    // （応答の処理は、再描画より先に動くことがある）。
    watchLoss: (channelId: string) => {
      const failures = () =>
        client.getQueryState(queryKey)?.errorUpdateCount ?? 0;
      const failuresBefore = failures();
      return {
        failed: () => failures() !== failuresBefore,
        rowLost: () =>
          !client
            .getQueryData<InfiniteData<ArchivedChannelPage>>(queryKey)
            ?.pages.some((page) =>
              page.items.some(
                ({ id, canRestore }) => id === channelId && canRestore,
              ),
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
