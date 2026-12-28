// 案件のスレッドの決定事項を、案件全体へ共有する投稿の本文（#561。5-2 AC-12・AC-14）。
// 既存の部屋への投稿（POST /api/rooms/:roomId/messages）でそのまま送るため、本文はここで組み立てる（サーバー・DB は変えない）。
// 決定文は各行を引用（>）に閉じ込める。閉じていないコードの囲み・見出し・HTML などを含めても、引用の終わりでブロックが閉じ、
// 見出しと「元のスレッドを開く」のリンクの段を壊さない。リンクは本文の Markdown の規則（絶対 URL だけをリンクにする）に合わせて絶対 URL にする。
import {
  isBlankMessageBody,
  MESSAGE_BODY_MAX_LENGTH,
} from "../../../../shared/message-rules";

export const DECISION_SHARE_HEADING = "【決定事項】";
export const DECISION_SHARE_LINK_TEXT = "元のスレッドを開く";
export const DECISION_SHARE_BLANK_MESSAGE = "決定文を入力してください";
export const DECISION_SHARE_TOO_LONG_MESSAGE = `見出しとリンクを含めて${MESSAGE_BODY_MAX_LENGTH}文字以内にしてください`;

export type DecisionShareSource = {
  caseId: string;
  parentMessageId: string;
  replyId: string;
};

/** 案件の画面で、元のスレッドを開き、対象の返信を示す URL（?thread=・?reply= は既存のスレッドの開き方） */
export function decisionShareThreadUrl(
  origin: string,
  { caseId, parentMessageId, replyId }: DecisionShareSource,
): string {
  const query = new URLSearchParams({
    thread: parentMessageId,
    reply: replyId,
  });
  return `${origin}/cases/${encodeURIComponent(caseId)}?${query.toString()}`;
}

// Markdown は CRLF・LF に加えて CR だけでも行を分ける。引用の外に出る行を作らないよう、同じ区切りで分ける
function quote(decision: string): string {
  return decision
    .split(/\r\n|\r|\n/)
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}

export function buildDecisionShareBody(
  decision: string,
  threadUrl: string,
): string {
  return [
    `**${DECISION_SHARE_HEADING}**`,
    "",
    quote(decision),
    "",
    `[${DECISION_SHARE_LINK_TEXT}](${threadUrl})`,
  ].join("\n");
}

/** 送れない理由（送れるときは null）。長さは組み立てた本文の UTF-16 の単位で数える（サーバーの上限と同じ） */
export function decisionShareProblem(
  decision: string,
  threadUrl: string,
): string | null {
  if (isBlankMessageBody(decision)) return DECISION_SHARE_BLANK_MESSAGE;
  if (
    buildDecisionShareBody(decision, threadUrl).length > MESSAGE_BODY_MAX_LENGTH
  )
    return DECISION_SHARE_TOO_LONG_MESSAGE;
  return null;
}
