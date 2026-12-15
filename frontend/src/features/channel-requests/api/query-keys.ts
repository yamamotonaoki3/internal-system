// チャンネルの作成申請のサーバーの状態のキー。書き込み（申請・取り下げ・承認・却下）が成功したら all を取り直す
// （自分の申請と審査一覧が一度に更新される）。
import type { RequestStatus } from "./channel-request-api";

export const channelRequestKeys = {
  all: ["channel-requests"] as const,
  mine: ["channel-requests", "mine"] as const,
  /** 全状態の審査一覧（S-11 の資格を失ったら捨てる） */
  reviews: ["channel-requests", "review"] as const,
  review: (status: RequestStatus) =>
    ["channel-requests", "review", status] as const,
  /** S-11 の決裁の書き込み（理由を含むため、資格を失ったら捨てる） */
  write: (userId: string) => ["channel-requests", "write", userId] as const,
};
