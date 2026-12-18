// 参加・部署の作成・改名・オーナー交代・無効化の成功の後、チャンネルのキーを取り直す前に呼ぶ。
// 最初の取得の途中（まだデータが無い）に invalidateQueries を呼ぶと、その取得に相乗りし、操作の前の応答が最新として残る（新しい行・名前・未読・（無効）が出ない）。
// データがある取得は、invalidateQueries が取り消して取り直すため、対象にしない
import type { QueryClient } from "@tanstack/react-query";
import { channelKeys } from "../api/query-keys";

export function cancelFirstOtherAnnouncements(
  queryClient: QueryClient,
  userId: string | undefined,
): Promise<void> {
  if (userId === undefined) return Promise.resolve();
  return queryClient.cancelQueries({
    queryKey: channelKeys.otherAnnouncementsOf(userId),
    predicate: (query) => query.state.data === undefined,
  });
}
