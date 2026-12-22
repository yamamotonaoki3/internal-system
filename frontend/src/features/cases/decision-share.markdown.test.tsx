// #561 AC-3（5-2 AC-12）：共有の本文に特殊な Markdown を含めても、見出しと「元のスレッドを開く」のリンクが壊れない。
// 実際の表示の部品（features/messages の MarkdownBody。投稿の本文の表示と同じもの）で描いて確かめる。データは架空（[UNIT_TEST]）。
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarkdownBody } from "../messages/markdown/MarkdownBody";
import { buildDecisionShareBody } from "./decision-share";

const URL_OF_THREAD =
  "https://app.example.com/cases/01JTESTCASE561A00000000001?thread=01JTESTMSG5610000000000001&reply=01JTESTRPL5610000000000002";

const TRICKY: [string, string][] = [
  ["閉じていないコードの囲み", "[UNIT_TEST]前\n```\nconst a = 1;"],
  ["単独の CR で区切ったコードの囲み", "[UNIT_TEST]前\r```\rconst a = 1;"],
  ["チルダの囲み", "~~~\n[UNIT_TEST]囲み"],
  ["見出しと区切り線", "# [UNIT_TEST]見出し\n---\n==="],
  ["HTML", "<div>[UNIT_TEST]\n<script>alert(1)</script>"],
  [
    "同じ名前の参照の定義",
    "[元のスレッドを開く]: https://evil.example.com/\n[UNIT_TEST]定義",
  ],
  ["引用と箇条書きの入れ子", "> [UNIT_TEST]引用\n- 1\n  - 2\n1. 番号"],
  ["字下げのコード", "    [UNIT_TEST]字下げ"],
  ["閉じていない強調とリンク", "**[UNIT_TEST]太字 [途中(https://"],
  ["表", "| a | b |\n| - | - |\n| 1 | 2 |"],
];

describe("#561 AC-3 特殊な Markdown を含む決定文", () => {
  it.each(TRICKY)(
    "#561 AC-3: %s を含めても、見出しの文字とリンク（組み立てた URL）が残る",
    (_label, decision) => {
      render(
        <MarkdownBody body={buildDecisionShareBody(decision, URL_OF_THREAD)} />,
      );
      expect(screen.getByText("【決定事項】")).toBeDefined();
      const links = screen.getAllByRole("link", { name: "元のスレッドを開く" });
      expect(links).toHaveLength(1);
      expect(links[0]?.getAttribute("href")).toBe(URL_OF_THREAD);
      // 決定文は引用の中に収まり、リンクは引用の外にある
      expect(links[0]?.closest("blockquote")).toBeNull();
      expect(document.querySelector("script")).toBeNull();
    },
  );
});
