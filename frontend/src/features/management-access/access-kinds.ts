// 資格を失うと中身が消える管理・決裁の画面の種類と、知らせの文（C-240 の 5。#506）。文はここだけで定義する。
// 名前・中身は文に入れない。値は「〜する権限」の前の部分。
export type AccessKind =
  | "department"
  | "channelFolder"
  | "channelManage"
  | "channelRequestReview"
  | "caseRequestReview";

// 文は呼ぶたびに作り、関数は宣言で書く。読み込み時に値が決まる形（定数・アロー関数の定数）は、
// ミューテーションテストがテストで壊せない
function accessKindLabels(): Readonly<Record<AccessKind, string>> {
  return {
    department: "部署を管理",
    channelFolder: "共通フォルダを管理",
    channelManage: "チャンネルを管理",
    channelRequestReview: "チャンネル作成を承認",
    caseRequestReview: "案件作成を承認",
  };
}

export function isAccessKind(value: string): value is AccessKind {
  return Object.hasOwn(accessKindLabels(), value);
}

/** 審査の画面で、申請 1 件だけが審査できなくなったとき（決裁の 404）の文。画面には残る */
export function reviewTargetLostText() {
  return "この申請は審査できなくなったため、閉じました";
}

export function accessLostText(kind: AccessKind) {
  return `${accessKindLabels()[kind]}する権限がなくなったため、ホームに移りました。`;
}
export function accessCheckingText(kind: AccessKind) {
  return `${accessKindLabels()[kind]}する権限を確認しています`;
}
export function accessRetryText(kind: AccessKind) {
  return `${accessKindLabels()[kind]}する権限をもう一度確認する`;
}

/** ホームへ移るときに、履歴の state に入れる印（一度だけ読む） */
export function accessLostState(kind: AccessKind) {
  return { managementAccessLost: kind } as const;
}
