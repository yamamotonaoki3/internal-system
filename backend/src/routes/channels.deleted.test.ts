import { afterEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  cleanupPurgeScenario,
  seedPurgeView,
  seedPurgeViewers,
} from "../../test/channel-purge-fixtures";
import { testId } from "../../test/role-fixtures";

const rooms = new Set<string>();
const missing = { code: "NOT_FOUND", message: "チャンネルが見つかりません" };
const deleted = {
  code: "CHANNEL_DELETED",
  message: "このチャンネルは削除されました",
};
afterEach(async () => {
  await cleanupPurgeScenario(rooms);
  rooms.clear();
});

const reads = (roomId: string) => [
  `/api/channels/${roomId}`,
  `/api/rooms/${roomId}/messages`,
  `/api/rooms/${roomId}/messages?after=${testId("498AFTER")}`,
];

it.each(["deleting", "deleted"] as const)(
  "#498 2-6 AC-7（AC-4・AC-5）: %s の詳細と一覧は、資格のある相手だけに削除を伝える",
  async (state) => {
    const { member, outsider } = await seedPurgeViewers();
    const publicRoom = await seedPurgeView(rooms, {
      actor: member.userId,
      visibility: "public",
      state,
    });
    const privateRoom = await seedPurgeView(rooms, {
      actor: member.userId,
      visibility: "private",
      state,
      viewers: [member.userId],
    });
    const archivedRoom = await seedPurgeView(rooms, {
      actor: member.userId,
      visibility: "public",
      state: "archived",
    });
    const archivedPrivateRoom = await seedPurgeView(rooms, {
      actor: member.userId,
      visibility: "private",
      state: "archived",
      viewers: [member.userId],
    });
    for (const path of reads(archivedRoom)) {
      const response = await apiRequest("GET", path, { token: outsider.token });
      expect(response.status, path).toBe(200);
      if (path === `/api/channels/${archivedRoom}`) {
        expect(await response.json()).toMatchObject({
          archived: true,
          canPost: false,
        });
      }
    }
    for (const [roomId, token, body] of [
      [publicRoom, outsider.token, deleted],
      [privateRoom, member.token, deleted],
      [privateRoom, outsider.token, missing],
      [archivedPrivateRoom, outsider.token, missing],
      [testId("498NONE"), outsider.token, missing],
    ] as const) {
      // S-05 メンバー一覧（listChannelMembers。C-252）も、詳細と同じ相手にだけ削除を伝える
      for (const path of [
        ...reads(roomId),
        `/api/channels/${roomId}/members`,
      ]) {
        const response = await apiRequest("GET", path, { token });
        expect(response.status, path).toBe(404);
        expect(await response.json(), path).toEqual(body);
      }
    }
    for (const [path, body] of [
      [`/api/channels/${privateRoom}/join`, undefined],
      [`/api/channels/${privateRoom}/invitations`, { userId: outsider.userId }],
      [`/api/rooms/${privateRoom}/messages`, { body: "[UNIT_TEST]#498 投稿" }],
    ] as const) {
      const response = await apiRequest("POST", path, {
        token: member.token,
        body,
      });
      expect(response.status, path).toBe(404);
      expect(await response.json(), path).toEqual(missing);
    }
    const marks = await apiRequest(
      "GET",
      `/api/rooms/${privateRoom}/change-request-marks`,
      { token: member.token },
    );
    expect(marks.status).toBe(404);
    expect(await marks.json()).toEqual(missing);
  },
);
