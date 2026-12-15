// 資格を失うと中身が消える管理・決裁の画面の種類と、知らせの文（C-240 の 5。#506）。文はここだけで定義する。
// 名前・中身は文に入れない。値は「〜する権限」の前の部分。
export const ACCESS_KINDS = {
  department: "部署を管理",
  channelFolder: "共通フォルダを管理",
  channelManage: "チャンネルを管理",
  channelRequestReview: "チャンネル作成を承認",
  caseRequestReview: "案件作成を承認",
} as const;

export type AccessKind = keyof typeof ACCESS_KINDS;

/** 審査の画面で、申請 1 件だけが審査できなくなったとき（決裁の 404）の文。画面には残る */
export const REVIEW_TARGET_LOST_TEXT =
  "この申請は審査できなくなったため、閉じました";

export const accessLostText = (kind: AccessKind) =>
  `${ACCESS_KINDS[kind]}する権限がなくなったため、ホームに移りました。`;
export const accessCheckingText = (kind: AccessKind) =>
  `${ACCESS_KINDS[kind]}する権限を確認しています`;
export const accessRetryText = (kind: AccessKind) =>
  `${ACCESS_KINDS[kind]}する権限をもう一度確認する`;

/** ホームへ移るときに、履歴の state に入れる印（一度だけ読む） */
export const accessLostState = (kind: AccessKind) =>
  ({ managementAccessLost: kind }) as const;
