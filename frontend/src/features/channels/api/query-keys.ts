// チャンネルのサーバーの状態のキー。参加したときは all を取り直す（一覧・サイドバー・詳細が一度に更新される）。
// 管理者用の一覧（#143-b）は、利用者の ID をキーに入れる（利用者が替わったときに前の利用者の一覧を出さない）。all の下なので、管理の操作の後に一緒に取り直される
import type { AdminChannelFilter, ChannelListFilter } from "./channel-api";

export const channelKeys = {
  all: ["channels"] as const,
  list: (filter: ChannelListFilter) => ["channels", "list", filter] as const,
  detail: (channelId: string) => ["channels", "detail", channelId] as const,
  /** 本人の他部署の欄（所属を問わない） */
  otherAnnouncementsOf: (userId: string) =>
    ["channels", "list", "other-announcements", userId] as const,
  /** 中身は本人の所属で決まるため、本人と所属をキーに入れる（異動の前の結果を使わない） */
  otherAnnouncements: (userId: string, departmentId: string) =>
    [...channelKeys.otherAnnouncementsOf(userId), departmentId] as const,
  adminLists: (userId: string) => ["channels", "admin", userId] as const,
  admin: (userId: string, filter: AdminChannelFilter) =>
    [...channelKeys.adminLists(userId), filter] as const,
  /** S-39 で、対象をまだ管理できるかを確かめる取得（EP-2-43） */
  adminChecks: (userId: string) => ["channels", "admin-check", userId] as const,
  adminCheck: (userId: string, channelId: string) =>
    [...channelKeys.adminChecks(userId), channelId] as const,
  archived: (userId: string) => ["channels", "archived", userId] as const,
  confirmation: (userId: string, channelId: string, listFailures: number) =>
    ["channels", "confirmation", userId, channelId, listFailures] as const,
};
