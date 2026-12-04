// 自分のプロフィール（表示名・ステータスなど）。サーバーの状態なので TanStack Query で扱う。
// ヘッダーがある間は 30 秒ごとに取り直す。隠れたタブでは既定の設定で止まる。
import { useQuery } from "@tanstack/react-query";
import { getMyProfile } from "../api/profile-api";
import { profileKeys } from "../api/query-keys";
import { statusRefreshInterval } from "../status-refresh";

export function useMyProfile() {
  return useQuery({
    queryKey: profileKeys.me,
    queryFn: getMyProfile,
    retry: false,
    refetchInterval: (query) => statusRefreshInterval(query.state.error),
  });
}
