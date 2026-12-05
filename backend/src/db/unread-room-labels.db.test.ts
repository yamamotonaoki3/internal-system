import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedCase } from "../../test/case-fixtures";
import { cleanupCaseRoomWorld } from "../../test/case-room-fixtures";
import { insertClient, setUserActive } from "../../test/case-request-fixtures";
import {
  DEPT_NOW,
  insertChannel,
  insertMember,
} from "../../test/department-fixtures";
import { insertDm } from "../../test/dm-fixtures";
import {
  insertMessagesAt,
  removeMember,
  setArchived,
  ulidAtMs,
} from "../../test/read-position-fixtures";
import {
  insertDepartment,
  insertUser,
  TEST_TAG,
} from "../../test/role-fixtures";
import { decodeCursor } from "../lib/cursor";
import { withDatabase } from "./database";
import { withReadPositions } from "./read-position.repository";
import { listUnreadRoomLabelRows } from "./unread-room-labels.sql";

const AT = Date.parse(DEPT_NOW) + 60_000;
const TITLE = `${TEST_TAG}240案件の件名`;
const CHANNEL = `${TEST_TAG}240チャンネル名`;
const PARTNER = "testuser_240_label_other";

let department: string;
let viewer: string;
let other: string;
let third: string;

beforeEach(async () => {
  department = await insertDepartment("240部屋の名前");
  viewer = await insertUser("testuser_240_label_viewer", department);
  other = await insertUser(PARTNER, department);
  third = await insertUser("testuser_240_label_third", department);
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
    .bind(PARTNER, other)
    .run();
});

afterEach(cleanupCaseRoomWorld);

async function channel(
  name: string,
  visibility: "public" | "private" = "public",
  id = ulidAtMs(AT - 30_000),
) {
  const roomId = await insertChannel({
    id,
    name,
    visibility,
    departmentId: department,
    purpose: "normal",
  });
  await insertMember(roomId, viewer);
  return roomId;
}

async function caseRoom() {
  const client = await insertClient("240部屋の取引先", { code: "QZQ" });
  return seedCase({
    n: 2402,
    title: TITLE,
    clientId: client.id,
    code: client.code,
    createdBy: other,
    departmentIds: [department],
    status: "closed",
    members: [{ userId: viewer, joinedAt: DEPT_NOW }],
  });
}

const labels = (ids: string[], includeCase = true) =>
  withDatabase(env, async (db) => {
    const candidates = ids.map((roomId) => ({
      roomId,
      lower: "",
      hasUnread: true,
    }));
    const rows = await listUnreadRoomLabelRows(
      db,
      viewer,
      candidates,
      includeCase,
    );
    return rows.flatMap(({ label }) => (label === null ? [] : [label]));
  });

describe("#240 AC-1 部屋の名前と表示対象", () => {
  it("#240 AC-1-c: 返す最新投稿の ID が ULID の条件を満たさないと失敗する", async () => {
    const roomId = await channel(CHANNEL);
    const [messageId] = await insertMessagesAt(roomId, other, AT, 1);
    await env.DB.prepare("UPDATE messages SET id = ? WHERE id = ?")
      .bind("91JTEST240MS00000000000001", messageId)
      .run();

    await expect(labels([roomId])).rejects.toThrow();
  });

  it("#240 AC-1-a T-11: チャンネル名、DM の相手の表示名、案件の件名と ID を返す。本人の投稿・削除・返信を除く", async () => {
    const joined = await channel(CHANNEL);
    const dm = await insertDm(viewer, other);
    const item = await caseRoom();
    const [messageId] = await insertMessagesAt(joined, other, AT, 1);
    await insertMessagesAt(joined, viewer, AT + 1, 1);
    const [deleted, reply] = await insertMessagesAt(joined, other, AT + 2, 2);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE messages SET deleted_at = ?, deleted_by = ? WHERE id = ?",
      ).bind(new Date(AT + 2).toISOString(), other, deleted),
      env.DB.prepare(
        "UPDATE messages SET parent_message_id = ? WHERE id = ?",
      ).bind(messageId, reply),
    ]);
    const [dmMessage] = await insertMessagesAt(dm, other, AT, 1);
    const [caseMessage] = await insertMessagesAt(item.roomId, other, AT, 1);
    const latestMessageAt = new Date(AT).toISOString();
    await setUserActive(other, false);

    expect(await labels([joined, dm, item.roomId])).toEqual(
      expect.arrayContaining([
        {
          roomId: joined,
          kind: "channel",
          name: CHANNEL,
          caseId: null,
          latestMessageId: messageId,
          latestMessageAt,
        },
        {
          roomId: dm,
          kind: "direct",
          name: PARTNER,
          caseId: null,
          latestMessageId: dmMessage,
          latestMessageAt,
        },
        {
          roomId: item.roomId,
          kind: "case",
          name: TITLE,
          caseId: item.id,
          latestMessageId: caseMessage,
          latestMessageAt,
        },
      ]),
    );
    const page = await withReadPositions(env, (r) =>
      r.listUnreadRooms(viewer, { limit: 20, includeCase: true }),
    );
    expect(page.items).toHaveLength(3);
    expect(page.items.find((row) => row.roomId === joined)?.count).toBe(1);
  });

  it("#240 AC-1-b T-12: 取得後に退出・アーカイブ・案件参加解除された部屋と、他人の DM を名前の SQL で再び除く", async () => {
    const kept = await channel(CHANNEL);
    const leftPublic = await channel(`${TEST_TAG}240公開`);
    const leftPrivate = await channel(`${TEST_TAG}240非公開`, "private");
    const archived = await channel(`${TEST_TAG}240アーカイブ`);
    const dm = await insertDm(viewer, other);
    const otherDm = await insertDm(other, third);
    const item = await caseRoom();
    const ids = [
      kept,
      leftPublic,
      leftPrivate,
      archived,
      dm,
      otherDm,
      item.roomId,
    ];
    for (const id of ids) await insertMessagesAt(id, other, AT, 1);
    expect((await labels(ids)).map((row) => row.roomId).sort()).toEqual(
      [kept, leftPublic, leftPrivate, archived, dm, item.roomId].sort(),
    );
    expect(await labels([item.roomId], false)).toEqual([]);

    await removeMember(leftPublic, viewer);
    await removeMember(leftPrivate, viewer);
    await setArchived(archived, true);
    await removeMember(item.roomId, viewer);
    expect((await labels(ids)).map((row) => row.roomId).sort()).toEqual(
      [kept, dm].sort(),
    );
    const page = await withReadPositions(env, (r) =>
      r.listUnreadRooms(viewer, { limit: 20, includeCase: true }),
    );
    expect(page.items.map((row) => row.roomId).sort()).toEqual(
      [kept, dm].sort(),
    );
    await setUserActive(viewer, false);
    expect(await labels(ids)).toEqual([]);
  });

  it("#240 AC-1-b T-13: 対象を部屋 ID 順に送り、未読 0 件のページにも続きがある", async () => {
    const noUnread = await channel(
      `${TEST_TAG}240既読`,
      "public",
      ulidAtMs(AT - 3),
    );
    const unread = await channel(CHANNEL, "private", ulidAtMs(AT - 2));
    const caseData = await caseRoom();
    await insertMessagesAt(unread, other, AT, 1);
    await insertMessagesAt(caseData.roomId, other, AT, 1);

    const first = await withReadPositions(env, (r) =>
      r.listUnreadRooms(viewer, { limit: 1, includeCase: false }),
    );
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    const cursor = decodeCursor(first.nextCursor ?? "");
    expect(cursor.id).toBe(noUnread);
    const second = await withReadPositions(env, (r) =>
      r.listUnreadRooms(viewer, { limit: 1, cursor, includeCase: false }),
    );
    expect(second.items).toMatchObject([
      { roomId: unread, name: CHANNEL, count: 1 },
    ]);
    expect(second.nextCursor).toBeNull();
  });
});
