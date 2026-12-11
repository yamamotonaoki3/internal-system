import { useQuery } from "@tanstack/react-query";
import { fetchChannel } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";

export function useChannelDetail(channelId: string) {
  return useQuery({
    queryKey: channelKeys.detail(channelId),
    queryFn: ({ signal }) => fetchChannel(channelId, signal),
    retry: false,
    // 画面は開いた後の応答を待って描くので、キャッシュが新しいとみなされる設定でも必ず聞き直す。
    refetchOnMount: "always",
  });
}
