import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { PERSONAL_ITEMS, personalId } from "../../test/personal-space-handlers";
import {
  caseSearchItem,
  respondCaseSearch,
  respondSearch,
  searchItem,
} from "../../test/search-handlers";
import { server } from "../../test/server";
import { renderInApp } from "../../test/thread-harness";
import { CaseSearchResults } from "./components/CaseSearchResults";
import { MessageSearchResults } from "./components/MessageSearchResults";

it("#436 2-8 AC-1 FE-11: 検索結果の投稿・ファイル名・案件の各行から登録する", async () => {
  const file = { id: personalId(10), name: "[UNIT_TEST] 検索対象436.txt" };
  const message = searchItem(1, {
    matchedIn: ["attachment"],
    matchedAttachments: [file],
  });
  const project = caseSearchItem(1, {
    title: "[UNIT_TEST] 検索対象436案件",
    isParticipant: true,
  });
  respondSearch([message]);
  respondCaseSearch([project]);
  const posts: unknown[] = [];
  server.use(
    http.post(PERSONAL_ITEMS, async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json(
        { code: "NOT_FOUND", message: "見つかりません" },
        { status: 404 },
      );
    }),
  );
  const { user } = renderInApp(
    <>
      <MessageSearchResults conditions={{ q: "検索対象" }} />
      <CaseSearchResults q="検索対象" />
    </>,
  );
  const messageResults = await screen.findByRole("list", {
    name: "検索結果の一覧",
  });
  const caseResults = await screen.findByRole("list", {
    name: "案件の検索結果の一覧",
  });
  expect(within(messageResults).getAllByRole("link")).toHaveLength(1);
  expect(within(messageResults).getByRole("link").getAttribute("href")).toBe(
    `/channels/${message.roomId}?thread=${message.messageId}`,
  );
  expect(posts).toEqual([]);
  await user.click(
    within(messageResults).getByRole("button", {
      name: `${message.author.displayName}の投稿を整理スペースに登録`,
    }),
  );
  await user.click(
    within(messageResults).getByRole("button", {
      name: `${file.name}を整理スペースに登録`,
    }),
  );
  await user.click(
    within(caseResults).getByRole("button", {
      name: `案件「${project.title}」を整理スペースに登録`,
    }),
  );
  expect((await within(caseResults).findByRole("alert")).textContent).toContain(
    "登録できません（見つからないか、閲覧できません）",
  );
  expect(posts).toEqual([
    { targetType: "message", targetId: message.messageId },
    { targetType: "file", targetId: file.id },
    { targetType: "case", targetId: project.id },
  ]);
});

it("#436 2-8 AC-1・AC-5: 案件の検索結果では参加者が登録できる", async () => {
  const member = caseSearchItem(1, { isParticipant: true });
  const outsider = caseSearchItem(2, { isParticipant: false });
  respondCaseSearch([member, outsider]);
  renderInApp(<CaseSearchResults q="案件" />);
  const results = await screen.findByRole("list", {
    name: "案件の検索結果の一覧",
  });
  expect(within(results).getAllByRole("link")).toHaveLength(2);
  expect(within(results).getAllByRole("button")).toHaveLength(1);
  expect(
    within(results).getByRole("button", {
      name: `案件「${member.title}」を整理スペースに登録`,
      exact: true,
    }),
  ).toBeDefined();
  expect(
    within(results).queryByRole("button", {
      name: `案件「${outsider.title}」を整理スペースに登録`,
      exact: true,
    }),
  ).toBeNull();
});
