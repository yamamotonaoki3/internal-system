import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { installDomStubs } from "../../test/app-shell-harness";
import {
  folderList,
  itemList,
  mockPersonalLists,
  PERSONAL_ITEMS,
  personalId,
} from "../../test/personal-space-handlers";
import { server } from "../../test/server";
import { renderInApp, SELF } from "../../test/thread-harness";
import { PersonalSpaceView } from "./components/PersonalSpaceView";

const date = "2026-12-03T00:00:00.000Z";
const roomName = "[UNIT_TEST] 登録元の部屋";
const authorDisplayName = "testuser_450";
const excerpt = "[UNIT_TEST] メッセージの抜粋";
const fileName = "[UNIT_TEST] 登録済みの添付.txt";
const retiredNotice = "この種類は登録できなくなりました";
const messageId = personalId(21);
const roomId = personalId(22);
const attachmentId = personalId(23);
const messageItem = {
  itemId: personalId(1),
  targetId: messageId,
  targetType: "message",
  sourceStatus: "available",
  folderId: null,
  registeredAt: date,
  display: {
    roomName,
    roomKind: "channel",
    authorDisplayName,
    createdAt: date,
    isReply: true,
    excerpt,
    hasBody: true,
    hasAttachments: true,
  },
  destination: {
    roomId,
    roomKind: "channel",
    messageId,
    parentMessageId: personalId(24),
  },
};
const availableFile = {
  itemId: personalId(2),
  targetId: attachmentId,
  targetType: "file",
  sourceStatus: "available",
  folderId: null,
  registeredAt: date,
  display: { name: fileName, roomName, roomKind: "channel" },
  destination: {
    roomId,
    roomKind: "channel",
    messageId,
    parentMessageId: null,
    attachmentId,
  },
};
const deletedFile = {
  ...availableFile,
  itemId: personalId(3),
  targetId: personalId(25),
  sourceStatus: "deleted",
  display: null,
  destination: null,
};

it.each([
  { viewport: "広い画面", desktop: true },
  { viewport: "狭い画面", desktop: false },
])(
  "#450 AC-6: $viewport で旧種類の登録には種類と案内と解除の操作だけを出す",
  async ({ desktop }) => {
    const stubs = installDomStubs();
    stubs.setDesktop(desktop);
    const items = [messageItem, availableFile, deletedFile];
    const removed: string[] = [];
    const remaining = () =>
      items.filter((item) => !removed.includes(item.itemId));
    mockPersonalLists({
      folders: () => folderList([], remaining().length),
      items: () => itemList(remaining()),
    });
    server.use(
      http.delete(`${PERSONAL_ITEMS}/:id`, ({ params }) => {
        removed.push(String(params.id));
        return new HttpResponse(null, { status: 204 });
      }),
    );

    try {
      const { user } = renderInApp(<PersonalSpaceView userId={SELF.id} />);
      const noticeElements = await screen.findAllByText(retiredNotice);
      expect(noticeElements).toHaveLength(3);
      expect(screen.getAllByText("［メッセージ］")).toHaveLength(1);
      expect(screen.getAllByText("［ファイル］")).toHaveLength(2);
      for (const notice of noticeElements) {
        const card = notice.closest("li");
        if (card === null) throw new Error("旧種類のカードがありません");
        expect(within(card).queryByRole("link")).toBeNull();
        expect(
          within(card).queryByRole("button", { name: /フォルダを変える/ }),
        ).toBeNull();
        expect(card.querySelector("time")).toBeNull();
        expect(within(card).getAllByRole("button")).toHaveLength(1);
      }
      for (const text of [
        roomName,
        authorDisplayName,
        excerpt,
        fileName,
        "削除済み",
      ]) {
        expect(screen.queryByText(text, { exact: true })).toBeNull();
      }

      if (desktop) {
        await user.click(
          screen.getByRole("button", {
            name: "登録できなくなったメッセージの登録を解除",
          }),
        );
      } else {
        await user.click(
          screen.getByRole("button", { name: /登録できなくなったメッセージ/ }),
        );
        const menu = within(screen.getByRole("menu"));
        expect(menu.getAllByRole("menuitem")).toHaveLength(1);
        await user.click(menu.getByRole("menuitem", { name: /登録を解除/ }));
      }
      await waitFor(() =>
        expect(screen.queryByText("［メッセージ］")).toBeNull(),
      );
      expect(removed).toEqual([messageItem.itemId]);
      expect(screen.getAllByText(retiredNotice)).toHaveLength(2);
    } finally {
      stubs.restore();
    }
  },
);
