import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { message, reply, respondReplies } from "../../test/message-handlers";
import { personalId } from "../../test/personal-space-handlers";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp, renderPane } from "../../test/thread-harness";
import { MessageList } from "./components/MessageList";

const file = {
  id: personalId(10),
  name: "[UNIT_TEST]450資料.txt",
  kind: "document",
  contentType: "text/plain",
  size: 11,
} as const;
const parent = message(1, { attachments: [file], body: "[UNIT_TEST]親450" });

it("#450 AC-1: チャンネルの投稿と添付に登録ボタンがない", () => {
  renderInApp(
    <MessageList
      messages={[parent]}
      isPending={false}
      error={null}
      canModifyOwn
      currentUserId={parent.author.id}
    />,
  );
  const log = within(screen.getByRole("log"));
  expect(log.getByRole("link", { name: file.name })).toBeDefined();
  expect(log.getByRole("button", { name: `${file.name}を削除` })).toBeDefined();
  expect(
    log.queryAllByRole("button", { name: /整理スペースに登録/ }),
  ).toHaveLength(0);
});

it("#450 AC-1: スレッドの親と返信に登録ボタンがない", async () => {
  const response = reply(parent, 2, { body: "[UNIT_TEST]返信450" });
  respondReplies({ parent, replies: [response] });
  respondThreadReadOnly();
  renderPane(parent.id);
  const pane = within(screen.getByRole("region", { name: "スレッド" }));
  await pane.findByText(response.body ?? "");
  expect(pane.getByText(parent.body)).toBeDefined();
  expect(
    pane.queryAllByRole("button", { name: /整理スペースに登録/ }),
  ).toHaveLength(0);
});
