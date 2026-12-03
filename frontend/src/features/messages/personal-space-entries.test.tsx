import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { message, reply } from "../../test/message-handlers";
import { personalId, PERSONAL_ITEMS } from "../../test/personal-space-handlers";
import { server } from "../../test/server";
import { renderInApp } from "../../test/thread-harness";
import { MessageList } from "./components/MessageList";

it("#436 2-8 AC-1・AC-7 FE-11: 投稿・返信・添付の入口からその対象だけを登録できる", async () => {
  const file = {
    id: personalId(10),
    name: "[UNIT_TEST]436資料.txt",
    kind: "document",
    contentType: "text/plain",
    size: 11,
  } as const;
  const parent = message(1, { attachments: [file], body: "[UNIT_TEST]親436" });
  const response = reply(parent, 2, {
    id: personalId(11),
    body: "[UNIT_TEST]返信436",
  });
  const removed = reply(parent, 3, {
    deleted: true,
    body: null,
    attachments: [file],
  });
  const posts: unknown[] = [];
  server.use(
    http.post(PERSONAL_ITEMS, async ({ request }) => {
      const body = await request.json();
      if (typeof body !== "object" || body === null)
        throw new Error("登録の本文がありません");
      posts.push(body);
      const alreadyRegistered = posts.length === 4;
      return HttpResponse.json(
        { ...body, itemId: personalId(90), folderId: null, alreadyRegistered },
        { status: alreadyRegistered ? 200 : 201 },
      );
    }),
  );
  const { user } = renderInApp(
    <MessageList
      messages={[parent, response, removed]}
      isPending={false}
      error={null}
    />,
  );
  const log = screen.getByRole("log");
  const button = (label: string) =>
    within(log).getByRole("button", {
      name: `${label}を整理スペースに登録`,
    });
  expect(posts).toEqual([]);
  for (const label of ["テスト太郎の投稿", file.name, "テスト太郎の返信"])
    await user.click(button(label));
  expect(
    await screen.findAllByText("登録しました", { exact: true }),
  ).toHaveLength(3);
  await user.click(button("テスト太郎の投稿"));
  expect(
    await screen.findByText("登録済みです", { exact: true }),
  ).toBeDefined();
  expect(posts).toEqual([
    { targetType: "message", targetId: parent.id },
    { targetType: "file", targetId: file.id },
    { targetType: "message", targetId: response.id },
    { targetType: "message", targetId: parent.id },
  ]);
  const deletedRow = screen
    .getByText("このメッセージは削除されました")
    .closest("li");
  expect(deletedRow?.querySelector("button")).toBeNull();
});
