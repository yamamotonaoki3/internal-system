// S-38 の一覧は利用者ごとにキャッシュし、画面を開き直すたびに現在の閲覧資格で取り直す。
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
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
  return {
    channels,
    // この利用者の旧ページと取得を破棄してから、先頭を取り直す。
    reloadFromFirstPage: () => client.resetQueries({ queryKey, exact: true }),
  };
}
