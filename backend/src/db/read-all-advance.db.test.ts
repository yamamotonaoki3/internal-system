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
  insertReadPosition,
  readPositionOf,
  readPositionRows,
  removeMember,
  ulidAtMs,
} from "../../test/read-position-fixtures";
import {
  insertDepartment,
  insertUser,
  TEST_TAG,
} from "../../test/role-fixtures";
import { withDatabase } from "./database";
import { advanceReadPositionsUpTo } from "./read-all-advance.sql";
import { withReadPositions } from "./read-position.repository";

const AT = Date.parse(DEPT_NOW) + 60_000;
const NOW = new Date(AT + 60_000).toISOString();

let dept: string;
let viewer: string;
let other: string;
let third: string;

beforeEach(async () => {
  dept = await insertDepartment("240一括既読");
  viewer = await insertUser("testuser_240_read_viewer", dept);
  other = await insertUser("testuser_240_read_other", dept);
  third = await insertUser("testuser_240_read_third", dept);
});

afterEach(cleanupCaseRoomWorld);

async function channel(
  label: string,
  {
    join = true,
    archived = false,
    visibility = "public" as "public" | "private",
  } = {},
) {
  const id = await insertChannel({
    name: `${TEST_TAG}240一括${label}`,
    departmentId: dept,
    purpose: "normal",
    visibility,
    archived,
  });
  if (join) await insertMember(id, viewer);
  return id;
}

async function caseRoom() {
  const client = await insertClient("240一括取引先", { code: "QZP" });
  const item = await seedCase({
    n: 2401,
    clientId: client.id,
    code: client.code,
    title: `${TEST_TAG}240終了案件`,
    createdBy: other,
    departmentIds: [dept],
    status: "closed",
    members: [{ userId: viewer, joinedAt: DEPT_NOW }],
  });
  return item.roomId;
}

async function post(roomId: string, at = AT) {
  const [lastReadMessageId] = await insertMessagesAt(roomId, other, at, 1);
  if (lastReadMessageId === undefined)
    throw new Error("テスト用の投稿がありません");
  return { roomId, lastReadMessageId };
}

type Room = Awaited<ReturnType<typeof post>>;

function advance(rooms: Room[], includeCase = true) {
  return withDatabase(env, (db) =>
    advanceReadPositionsUpTo(db, {
      userId: viewer,
      rooms,
      includeCase,
      now: NOW,
    }),
  );
}

describe("#240 AC-2 一括既読の書き込み条件", () => {
  it("#240 AC-2-a/b/f T-1/3/5: 参加中の部屋だけを進め、再送・他人・スレッドの位置は変えない", async () => {
    const first = await channel("1");
    const second = await channel("2");
    const dm = await insertDm(viewer, other);
    const old = await post(first, AT - 1);
    const rooms = [await post(first), await post(second), await post(dm)];
    await insertReadPosition(other, first, old.lastReadMessageId);
    await env.DB.prepare(
      "INSERT INTO thread_read_positions (user_id, parent_message_id, last_read_message_id, updated_at) VALUES (?, ?, ?, ?)",
    )
      .bind(viewer, old.lastReadMessageId, old.lastReadMessageId, DEPT_NOW)
      .run();

    expect(await advance(rooms)).toBe(3);
    for (const room of rooms)
      expect(await readPositionOf(viewer, room.roomId)).toBe(
        room.lastReadMessageId,
      );
    expect(await readPositionOf(other, first)).toBe(old.lastReadMessageId);
    const thread = await env.DB.prepare(
      "SELECT last_read_message_id, updated_at FROM thread_read_positions WHERE user_id = ? AND parent_message_id = ?",
    )
      .bind(viewer, old.lastReadMessageId)
      .first();
    expect(thread).toEqual({
      last_read_message_id: old.lastReadMessageId,
      updated_at: DEPT_NOW,
    });
    expect(
      (
        await withReadPositions(env, (r) =>
          r.listUnread(viewer, { limit: 20, includeCase: true }),
        )
      ).items,
    ).toEqual([]);
    const after = await readPositionRows();
    expect(await advance(rooms)).toBe(0);
    expect(await readPositionRows()).toEqual(after);
  });

  it("#240 AC-2-b T-2/7: 退出・非参加・他人の DM・アーカイブ・案件の権限なしは作成も更新もしない", async () => {
    const left = await channel("退出");
    await removeMember(left, viewer);
    const denied = await Promise.all([
      channel("公開非参加", { join: false }),
      Promise.resolve(left),
      channel("非公開非参加", { join: false, visibility: "private" }),
      channel("アーカイブ", { archived: true }),
      insertDm(other, third),
      caseRoom(),
    ]);
    const forbidden = await Promise.all(denied.map((id) => post(id)));
    const allowed = await post(await channel("許可"));
    expect(await advance([...forbidden, allowed], false)).toBe(1);
    for (const id of denied)
      expect(await readPositionOf(viewer, id)).toBeNull();

    const old = ulidAtMs(AT - 1);
    for (const id of denied) await insertReadPosition(viewer, id, old);
    expect(await advance(forbidden, false)).toBe(0);
    for (const id of denied) expect(await readPositionOf(viewer, id)).toBe(old);
    const closed = forbidden.at(-1);
    if (closed === undefined) throw new Error("終了案件がありません");
    expect(await advance([closed], true)).toBe(1);
    expect(await readPositionOf(viewer, closed.roomId)).toBe(
      closed.lastReadMessageId,
    );
  });

  it("#240 AC-2-a/b T-4: 古い位置・別の部屋の投稿・存在しない投稿は既読を進めない", async () => {
    const first = await channel("最新を維持");
    const second = await channel("別室");
    const old = await post(first, AT);
    const newer = await post(first, AT + 2);
    const otherPost = await post(second, AT + 3);
    await insertReadPosition(viewer, first, newer.lastReadMessageId);
    expect(await advance([old])).toBe(0);
    expect(
      await advance([
        { roomId: first, lastReadMessageId: otherPost.lastReadMessageId },
      ]),
    ).toBe(0);
    expect(
      await advance([{ roomId: second, lastReadMessageId: ulidAtMs(AT + 4) }]),
    ).toBe(0);
    expect(await readPositionOf(viewer, first)).toBe(newer.lastReadMessageId);
    expect(await readPositionOf(viewer, second)).toBeNull();
  });

  it("#240 AC-2-d T-6: 表示した投稿の ID より後に届いた投稿は、既読の前後とも未読に残る", async () => {
    const roomId = await channel("表示した位置");
    const first = await post(roomId);
    const list = () =>
      withReadPositions(env, (r) =>
        r.listUnreadRooms(viewer, { limit: 20, includeCase: true }),
      );
    const before = await list();
    expect(before.items).toMatchObject([
      { roomId, latestMessageId: first.lastReadMessageId },
    ]);
    const [shown] = before.items;
    if (shown === undefined) throw new Error("表示する未読がありません");
    const second = await post(roomId, AT + 1);
    await advance([{ roomId, lastReadMessageId: shown.latestMessageId }]);
    expect((await list()).items).toMatchObject([
      { roomId, count: 1, latestMessageId: second.lastReadMessageId },
    ]);
    const thirdPost = await post(roomId, AT + 2);
    expect((await list()).items).toMatchObject([
      { roomId, count: 2, latestMessageId: thirdPost.lastReadMessageId },
    ]);
  });

  it("#240 AC-2-b T-8: 書き込み時に本人が無効ならチャンネル・DM・案件の行を作成も更新もしない", async () => {
    const ids = [
      await channel("無効"),
      await insertDm(viewer, other),
      await caseRoom(),
    ];
    const rooms = await Promise.all(ids.map((id) => post(id)));
    await setUserActive(viewer, false);
    expect(await advance(rooms)).toBe(0);
    for (const id of ids) expect(await readPositionOf(viewer, id)).toBeNull();

    const old = ulidAtMs(AT - 1);
    for (const id of ids) await insertReadPosition(viewer, id, old);
    const before = await readPositionRows();
    expect(await advance(rooms)).toBe(0);
    expect(await readPositionRows()).toEqual(before);
  });

  it.each([true, false])(
    "#240 AC-2-a T-10: 同時の個別既読・一括既読どうしは最大の位置を残す（先に古い要求 %s）",
    async (oldFirst) => {
      const roomId = await channel("同時");
      const old = await post(roomId);
      const newer = await post(roomId, AT + 1);
      const bulkOld = () => advance([old]);
      const individual = () =>
        withReadPositions(env, (r) =>
          r.advance({
            userId: viewer,
            roomId,
            messageId: newer.lastReadMessageId,
            now: NOW,
          }),
        );
      const operations = oldFirst
        ? [bulkOld, individual]
        : [individual, bulkOld];
      await Promise.all(operations.map((operation) => operation()));
      expect(await readPositionOf(viewer, roomId)).toBe(
        newer.lastReadMessageId,
      );

      const last = await post(roomId, AT + 2);
      const bulkNew = () => advance([last]);
      const both = oldFirst ? [bulkOld, bulkNew] : [bulkNew, bulkOld];
      await Promise.all(both.map((operation) => operation()));
      expect(await readPositionOf(viewer, roomId)).toBe(last.lastReadMessageId);
    },
  );
});
