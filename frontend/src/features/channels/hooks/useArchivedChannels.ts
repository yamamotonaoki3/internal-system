// S-38 の一覧は利用者ごとにキャッシュし、画面を開き直すたびに現在の閲覧資格で取り直す。
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSession, useSignedInUserId } from "../../auth";
import { fetchArchivedChannels } from "../api/channel-api";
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
    queryFn: ({ pageParam }) => fetchArchivedChannels(pageParam),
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
    // この利用者の旧ページと取得を破棄してから、先頭を取り直す。
    reloadFromFirstPage: () => {
      const reset = client.resetQueries({ queryKey, exact: true });
      setReloaded(true);
      return reset;
    },
  };
}
