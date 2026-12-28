// #561 AC-3・AC-5（5-2 AC-12・AC-14）：決定事項の共有の本文の組み立て（純関数）。データは架空（[UNIT_TEST]）。
// 契約（実装の担当へ。テストが決めたもの）：features/cases/decision-share.ts が次を公開する。
//   decisionShareThreadUrl(origin, { caseId, parentMessageId, replyId })：`${origin}/cases/<caseId>?thread=<親ID>&reply=<返信ID>`（ID は URL 用に符号化）
//   buildDecisionShareBody(decision, threadUrl)：「**【決定事項】**」・空行・決定文を各行「> 」で引用（空行は「>」だけ。CRLF も行の区切り）・空行・
//     「[元のスレッドを開く](<threadUrl>)」を改行でつないだ文字列
//   decisionShareProblem(decision, threadUrl)：送れない理由。空白・改行だけは「決定文を入力してください」、組み立てた本文が 4,000 UTF-16 単位を超えると
//     「見出しとリンクを含めて4000文字以内にしてください」。送れるときは null
//   期待値は実装から写さず、上の形から独立に作る。
import { describe, expect, it } from "vitest";
import {
  buildDecisionShareBody,
  decisionShareProblem,
  decisionShareThreadUrl,
} from "./decision-share";

const ORIGIN = "https://app.example.com";
const URL_OF_THREAD =
  "https://app.example.com/cases/01JTESTCASE561A00000000001?thread=01JTESTMSG5610000000000001&reply=01JTESTRPL5610000000000002";
const BLANK = "決定文を入力してください";
const TOO_LONG = "見出しとリンクを含めて4000文字以内にしてください";

describe("#561 AC-3 元のスレッドへのリンク", () => {
  it("#561 AC-3: 案件の画面で、親のスレッドと対象の返信を開く絶対 URL を作る", () => {
    expect(
      decisionShareThreadUrl(ORIGIN, {
        caseId: "01JTESTCASE561A00000000001",
        parentMessageId: "01JTESTMSG5610000000000001",
        replyId: "01JTESTRPL5610000000000002",
      }),
    ).toBe(URL_OF_THREAD);
  });

  it("#561 AC-3: ID に URL で意味を持つ文字があっても、符号化してパス・クエリを壊さない", () => {
    expect(
      decisionShareThreadUrl(ORIGIN, {
        caseId: "a/b?c",
        parentMessageId: "p&q",
        replyId: "r#s",
      }),
    ).toBe("https://app.example.com/cases/a%2Fb%3Fc?thread=p%26q&reply=r%23s");
  });
});

describe("#561 AC-3 本文の形", () => {
  it("#561 AC-3: 見出し・引用にした決定文・リンクの順に並べる", () => {
    expect(
      buildDecisionShareBody(
        "[UNIT_TEST]取り外しと搬出を含めます",
        URL_OF_THREAD,
      ),
    ).toBe(`**【決定事項】**

> [UNIT_TEST]取り外しと搬出を含めます

[元のスレッドを開く](${URL_OF_THREAD})`);
  });

  it("#561 AC-3: 複数行は各行を引用にし、空行は「>」だけにする（CRLF も行の区切り）", () => {
    expect(
      buildDecisionShareBody(
        "[UNIT_TEST]1行目\r\n\r\n- 箇条\n3行目",
        URL_OF_THREAD,
      ),
    ).toBe(`**【決定事項】**

> [UNIT_TEST]1行目
>
> - 箇条
> 3行目

[元のスレッドを開く](${URL_OF_THREAD})`);
  });

  it("#561 AC-3: 単独の CR も行の区切りにし、各行を引用にする（Markdown は CR だけでも行を分けるため）", () => {
    expect(buildDecisionShareBody("[UNIT_TEST]前\r```\r\r後", URL_OF_THREAD))
      .toBe(`**【決定事項】**

> [UNIT_TEST]前
> \`\`\`
>
> 後

[元のスレッドを開く](${URL_OF_THREAD})`);
  });
});

describe("#561 AC-5 送れない本文", () => {
  it("#561 AC-5: 空・空白・改行だけの決定文は送れない", () => {
    expect(decisionShareProblem("", URL_OF_THREAD)).toBe(BLANK);
    expect(decisionShareProblem(" \n\t　\r\n", URL_OF_THREAD)).toBe(BLANK);
  });

  it("#561 AC-5: 見出し・リンクを含めた本文が 4,000 単位ちょうどなら送れ、1単位でも超えると送れない", () => {
    const overhead = buildDecisionShareBody("", URL_OF_THREAD).length;
    // 1行の決定文は「> 」の2単位が足される（空の決定文では「>」の1単位）
    const fits = "あ".repeat(4000 - overhead - 1);
    expect(buildDecisionShareBody(fits, URL_OF_THREAD).length).toBe(4000);
    expect(decisionShareProblem(fits, URL_OF_THREAD)).toBeNull();
    expect(decisionShareProblem(`${fits}い`, URL_OF_THREAD)).toBe(TOO_LONG);
  });

  it("#561 AC-5: 長さは UTF-16 の単位で数える（サロゲートペアは2単位）", () => {
    const overhead = buildDecisionShareBody("", URL_OF_THREAD).length;
    const room = 4000 - overhead - 1;
    const emoji = "😀"; // 2単位
    const fits = "a".repeat(room - 2) + emoji;
    expect(decisionShareProblem(fits, URL_OF_THREAD)).toBeNull();
    expect(decisionShareProblem(`${fits}a`, URL_OF_THREAD)).toBe(TOO_LONG);
  });
});
