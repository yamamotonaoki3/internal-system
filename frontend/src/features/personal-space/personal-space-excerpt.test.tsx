import { screen } from "@testing-library/react";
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
  const items = ["要点 <strong>文字</strong>", ""].map((excerpt, index) => ({
    itemId: personalId(index + 10),
    targetType: "message",
    targetId: personalId(index + 20),
    folderId: null,
    registeredAt: "2026-12-03T00:00:00.000Z",
    sourceStatus: "available",
    display: {
      roomName: "[UNIT_TEST] 投稿の部屋",
      roomKind: "channel",
      authorDisplayName: "testuser_436",
      createdAt: "2026-12-03T00:00:00.000Z",
      isReply: false,
      excerpt,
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
    screen.getByText("（添付ファイルのみ）", { exact: true }),
  ).toBeDefined();
});
