// 検索（#155・S-15）のサーバーの状態のキー。利用者の ID を含める（ログインし直した別の利用者に、前の利用者の結果を見せないため。ADR-0030）。
// 資格を失ったときは、どの部屋の抜粋が入っているかをキーから決められないため、その利用者の検索の結果を全部取り除く（user の前方一致）。
export type MessageSearchConditions = {
  q: string;
  roomId?: string;
  from?: string;
  to?: string;
};

const all = ["search"] as const;

export const searchKeys = {
  all,
  user: (userId: string) => [...all, userId] as const,
  /** メッセージの区画の全体（区画を離れるときの後始末に使う。ほかの区画の取得は止めない） */
  messagesAll: (userId: string) => [...all, userId, "messages"] as const,
  /** pageCount は1ページ目から取るページ数（「さらに表示」で増える） */
  messages: (
    userId: string,
    conditions: MessageSearchConditions,
    pageCount: number,
  ) => [...all, userId, "messages", conditions, pageCount] as const,
  /** 案件の区画の全体（区画を離れるときの後始末に使う） */
  casesAll: (userId: string) => [...all, userId, "cases"] as const,
  /** 案件の区画は語だけで取る（部屋・期間で絞らない） */
  cases: (userId: string, q: string, pageCount: number) =>
    [...all, userId, "cases", { q }, pageCount] as const,
};
