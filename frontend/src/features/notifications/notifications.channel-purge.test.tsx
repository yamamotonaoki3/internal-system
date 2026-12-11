import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  notification,
  respondNotifications,
} from "../../test/notification-handlers";
import { renderInApp } from "../../test/thread-harness";
import { NotificationList } from "./index";

it.each([true, false])(
  "#498 2-6 AC-7（AC-5）: 通知を既読にする時点の roomDeleted で案内し、移動しない（一覧での状態 %s）",
  async (roomDeleted) => {
    const item = notification(1, {
      kind: "channel_request.approved",
      roomId: "01JTESTROOM00000000000R498",
      roomDeleted,
    });
    const world = respondNotifications({ items: [item] });
    const { user, client, unmount } = renderInApp(<NotificationList />, {
      path: "/notifications",
    });
    try {
      const row = await screen.findByRole("listitem");
      expect(row.textContent?.includes("（削除済み）")).toBe(roomDeleted);
      const current = world.items[0];
      if (current === undefined) throw new Error("通知がありません");
      current.roomDeleted = true;
      await user.click(within(row).getByRole("button"));
      expect(
        await screen.findByText("このチャンネルは削除済みです"),
      ).toBeTruthy();
      expect(world.readPosts).toEqual([item.id]);
      expect(screen.getByTestId("url").textContent).toBe("/notifications");
    } finally {
      unmount();
      client.clear();
    }
  },
);
