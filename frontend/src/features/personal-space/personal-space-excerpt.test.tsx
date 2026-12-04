import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  folderList,
  itemList,
  mockPersonalLists,
  personalId,
} from "../../test/personal-space-handlers";
import { renderInApp, SELF } from "../../test/thread-harness";
import { PersonalSpaceView } from "./components/PersonalSpaceView";

it("#436 2-8 AC-3: 整理スペースのカードは本文の抜粋を文字として出し、添付だけの投稿には案内を出す", async () => {
  const items = [
    {
      excerpt: "要点 <strong>文字</strong>",
      hasBody: true,
      hasAttachments: false,
    },
    { excerpt: "", hasBody: false, hasAttachments: true },
    { excerpt: "", hasBody: true, hasAttachments: true },
    { excerpt: "", hasBody: true, hasAttachments: false },
    { excerpt: "", hasBody: false, hasAttachments: false },
  ].map((body, index) => ({
    itemId: personalId(index + 10),
    targetType: "message",
    targetId: personalId(index + 20),
    folderId: null,
    registeredAt: "2026-12-03T00:00:00.000Z",
    sourceStatus: "available",
    display: {
      roomName: `[UNIT_TEST] 投稿の部屋 ${index + 1}`,
      roomKind: "channel",
      authorDisplayName: "testuser_436",
      createdAt: "2026-12-03T00:00:00.000Z",
      isReply: false,
      ...body,
    },
    destination: {
      roomId: personalId(30),
      roomKind: "channel",
      messageId: personalId(index + 20),
      parentMessageId: null,
    },
  }));
  mockPersonalLists({
    folders: () => folderList([], items.length),
    items: () => itemList(items),
  });
  renderInApp(<PersonalSpaceView userId={SELF.id} />);
  expect(
    await screen.findByText("要点 <strong>文字</strong>", { exact: true }),
  ).toBeDefined();
  expect(
    screen.getAllByText("（添付ファイルのみ）", { exact: true }),
  ).toHaveLength(1);
  expect(screen.getAllByRole("link", { name: /元の場所へ移動/ })).toHaveLength(
    5,
  );
  for (const [index, item] of items.entries()) {
    const link = screen.getByRole("link", {
      name: `${item.display.roomName}の元の場所へ移動`,
    });
    const card = link.closest("li");
    if (card === null)
      throw new Error("登録したメッセージのカードがありません");
    const label = within(card).queryByText("（添付ファイルのみ）", {
      exact: true,
    });
    expect(label !== null).toBe(index === 1);
    expect(card.querySelector("p:empty")).toBeNull();
  }
});
