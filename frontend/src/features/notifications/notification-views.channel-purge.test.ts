import { expect, it } from "vitest";
import { NOTIFICATION_VIEWS } from "./notification-views";

it("#498 2-6 AC-8（AC-2）: 削除完了の通知は固定の文で移動先がない", () => {
  const view = NOTIFICATION_VIEWS["channel.purge_completed"];
  expect(view.label).toBe("アーカイブしたチャンネルの削除が完了しました");
  expect(
    view.to({
      id: "01JTESTNOTE000000000000498",
      kind: "channel.purge_completed",
      roomId: null,
      messageId: null,
      targetId: "01JTESTROOM00000000000R498",
      reason: null,
      readAt: null,
      createdAt: "2026-12-10T09:00:00.000Z",
      roomArchived: false,
      roomDeleted: false,
    }),
  ).toBeNull();
});
