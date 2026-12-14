// 資格を失うと中身が消える管理画面の種類と、知らせの文（C-240 の 5。#506）。文はここだけで定義する。
// 名前・中身は文に入れない。
export const ACCESS_KINDS = {
  department: "部署",
  channelFolder: "共通フォルダ",
  channelManage: "チャンネル",
} as const;

export type AccessKind = keyof typeof ACCESS_KINDS;

export const accessLostText = (kind: AccessKind) =>
  `${ACCESS_KINDS[kind]}を管理する権限がなくなったため、ホームに移りました。`;
export const accessCheckingText = (kind: AccessKind) =>
  `${ACCESS_KINDS[kind]}を管理する権限を確認しています`;
export const accessRetryText = (kind: AccessKind) =>
  `${ACCESS_KINDS[kind]}を管理する権限をもう一度確認する`;

/** ホームへ移るときに、履歴の state に入れる印（一度だけ読む） */
export const accessLostState = (kind: AccessKind) =>
  ({ managementAccessLost: kind }) as const;
