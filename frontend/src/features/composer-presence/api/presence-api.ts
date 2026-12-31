// API 層：書き込み中の人数（#501、EP-2-48）の通信はここに書く。共通の apiClient（services/）を使う（C-46）。
// C1-確認では人数の取得だけ。書き込み中の報告（C1-報告）と呼びかけ（C2）は、この後の工程でここに足す。
import { z } from "zod";
import { apiClient } from "../../../services/api-client";

// 人数以外（誰が・何を書いているか）は受け取らない（AC-4）。余計な項目がある応答は契約違反として失敗にする
const composerCountSchema = z.strictObject({
  count: z.number().int().nonnegative(),
});

/**
 * 人数のキー。開いた回（opening）ごとに分け、同じ QueryClient でも閉じた回の結果を開き直した回に使わない。
 * 利用者もキーに入れる（利用者が替わったときに前の利用者の人数を使わない）
 */
export const composerPresenceKeys = {
  all: ["composer-presence"] as const,
  count: (userId: string, channelId: string, opening: number) =>
    ["composer-presence", "count", userId, channelId, opening] as const,
};

/**
 * 書き込み中の人数（EP-2-48）。読み取りの失敗の方針に渡さず、すぐに失敗を返す（送る直前の確認を、通信の復帰待ちで止めないため）。
 * 失敗は ApiError のまま、形の違う応答は検証の失敗のまま返す（0人にしない）
 */
export async function fetchComposerCount(
  channelId: string,
  options: { signal?: AbortSignal } = {},
): Promise<number> {
  const response = await apiClient.get(
    `/channels/${encodeURIComponent(channelId)}/composers`,
    { readFailureMode: "immediate", signal: options.signal },
  );
  return composerCountSchema.parse(response.data).count;
}
