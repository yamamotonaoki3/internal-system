import { useInfiniteQuery } from "@tanstack/react-query";
import {
  fetchChannelFolders,
  type FolderView,
} from "../api/channel-folder-api";
import { channelFolderKeys } from "../api/query-keys";

export function useChannelFolders(
  userId: string | undefined,
  scope: string,
  mode: FolderView = "normal",
) {
  return useInfiniteQuery({
    queryKey: channelFolderKeys.list(userId ?? "", scope, mode),
    enabled: userId !== undefined && scope !== "",
    queryFn: ({ pageParam, signal }) =>
      fetchChannelFolders(scope, mode, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
    refetchOnMount: "always",
  });
}
