import type { FolderView } from "./channel-folder-api";

export const channelFolderKeys = {
  all: ["channel-folders"] as const,
  list: (userId: string, scope: string, mode: FolderView) =>
    ["channel-folders", userId, scope, mode] as const,
  /** 管理の画面の書き込み。資格を失ったときに、この利用者の分をまとめて捨てる */
  write: (userId: string) => ["channel-folder-write", userId] as const,
  /** 書き込みは範囲ごとに分け、範囲の喪失では失った範囲の分だけを捨てる */
  writeIn: (userId: string, scope: string) =>
    [...channelFolderKeys.write(userId), scope] as const,
  /** 専用の取得で確かめた所属。一覧の取り直しに混ぜないため、all の外に置く */
  checkedRange: (userId: string) => ["channel-folder-range", userId] as const,
};
