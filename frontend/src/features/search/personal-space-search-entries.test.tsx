import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { personalId } from "../../test/personal-space-handlers";
import {
  caseSearchItem,
  respondCaseSearch,
  respondSearch,
  searchItem,
} from "../../test/search-handlers";
import { renderInApp } from "../../test/thread-harness";
import { CaseSearchResults } from "./components/CaseSearchResults";
import { MessageSearchResults } from "./components/MessageSearchResults";

it("#450 AC-1: 投稿とファイル名の検索結果に登録ボタンがない", async () => {
  const file = { id: personalId(10), name: "[UNIT_TEST] 検索対象450.txt" };
  const message = searchItem(1, {
    excerpt: "検索対象を含む本文",
    matchedIn: ["body", "attachment"],
    matchedAttachments: [file],
  });
  respondSearch([message]);
  renderInApp(<MessageSearchResults conditions={{ q: "検索対象" }} />);
  const results = within(
    await screen.findByRole("list", { name: "検索結果の一覧" }),
  );
  const link = results.getByRole("link", { name: message.excerpt });
  expect(link.getAttribute("href")).toBe(
    `/channels/${message.roomId}?thread=${message.messageId}`,
  );
  const fileNames = within(
    results.getByRole("list", { name: "一致したファイル名" }),
  );
  expect(fileNames.getByRole("listitem").textContent).toBe(file.name);
  expect(fileNames.getByText("検索対象").tagName).toBe("MARK");
  expect(
    results.queryAllByRole("button", { name: /整理スペースに登録/ }),
  ).toHaveLength(0);
});

it("#450 AC-1: 案件の検索結果に参加者向けの登録ボタンもない", async () => {
  const member = caseSearchItem(1, { isParticipant: true });
  const outsider = caseSearchItem(2, { isParticipant: false });
  respondCaseSearch([member, outsider]);
  renderInApp(<CaseSearchResults q="案件" />);
  const results = within(
    await screen.findByRole("list", { name: "案件の検索結果の一覧" }),
  );
  expect(results.getAllByRole("link")).toHaveLength(2);
  expect(
    results.queryAllByRole("button", { name: /整理スペースに登録/ }),
  ).toHaveLength(0);
});
