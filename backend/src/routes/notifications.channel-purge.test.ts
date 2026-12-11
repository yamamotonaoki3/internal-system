import { afterEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  cleanupPurgeScenario,
  seedPurgeView,
  seedPurgeViewers,
} from "../../test/channel-purge-fixtures";
import { insertNotification } from "../../test/notification-fixtures";
import { testId } from "../../test/role-fixtures";

const path = "/api/me/notifications";
const rooms = new Set<string>();
afterEach(async () => {
  await cleanupPurgeScenario(rooms);
  rooms.clear();
});

it.each(["deleting", "deleted"] as const)(
  "#498 2-6 AC-7（AC-5・重大5）: %s の非公開チャンネルの通知は、確定時の参加者だけに削除済みを伝える",
  async (state) => {
    const { member, outsider } = await seedPurgeViewers();
    const roomId = await seedPurgeView(rooms, {
      actor: member.userId,
      visibility: "private",
      state,
      viewers: [member.userId],
    });
    const kinds = [
      "channel_request.approved",
      "channel.archived",
      "channel.restored",
      "test_kind",
    ];
    const notices = [];
    for (const [viewer, canSeeDeletion] of [
      [member, true],
      [outsider, false],
    ] as const) {
      const items = [];
      for (const kind of kinds) {
        const id = await insertNotification({
          id: testId("498NOTE"),
          userId: viewer.userId,
          kind,
          roomId,
        });
        items.push({
          id,
          kind,
          roomId,
          roomDeleted: canSeeDeletion && kind !== "test_kind",
          roomArchived: false,
        });
      }
      notices.push({ viewer, items });
    }

    for (const { viewer, items } of notices) {
      const response = await apiRequest("GET", path, { token: viewer.token });
      expect(response.status).toBe(200);
      const page = (await response.json()) as { items: unknown[] };
      expect(page).toEqual({
        items: expect.arrayContaining(
          items.map((item) => expect.objectContaining(item)),
        ),
        nextCursor: null,
      });
      expect(page.items).toHaveLength(items.length);
      for (const item of items) {
        const read = await apiRequest("POST", `${path}/${item.id}/read`, {
          token: viewer.token,
        });
        expect(read.status).toBe(200);
        expect(await read.json()).toMatchObject({
          ...item,
          readAt: expect.any(String),
        });
      }
    }
    const otherNotice = notices[0]?.items[0]?.id;
    expect(otherNotice).toBeDefined();
    expect(
      (
        await apiRequest("POST", `${path}/${otherNotice}/read`, {
          token: outsider.token,
        })
      ).status,
    ).toBe(404);
  },
);
