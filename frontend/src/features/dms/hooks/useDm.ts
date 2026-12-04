// DM の詳細（相手・投稿できるか）。表示中は 30 秒ごとに取り直す。当事者でない・存在しない（404）場合は定期取得を止める。
import { useQuery } from "@tanstack/react-query";
import { statusRefreshInterval } from "../../profile";
import { fetchDm } from "../api/dm-api";
import { dmKeys } from "../api/query-keys";

export function useDm(roomId: string) {
  return useQuery({
    queryKey: dmKeys.detail(roomId),
    queryFn: () => fetchDm(roomId),
    retry: false,
    refetchInterval: (query) => statusRefreshInterval(query.state.error),
  });
}
