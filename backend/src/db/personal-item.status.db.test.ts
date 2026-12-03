import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  AT,
  cleanupPersonalSpace,
  seedPeople,
  seedTargets,
} from "../../test/personal-space-fixtures";
import { insertMessageRow } from "../../test/related-reads-fixtures";
import { testId } from "../../test/role-fixtures";
import { withDatabase } from "./database";
import { personalTargetStatusSql } from "./personal-item.sql";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it("#420 2-8 AC-5: チャンネルの用途が通常でも、案件の部屋の投稿には案件の閲覧権限が必要", async () => {
  const { project } = await seedTargets(people);
  const userId = people.a.userId;
  const roomId = project.roomId;
  const id = testId("420CASEPOST");
  await insertMessageRow({ id, roomId, senderId: userId });
  await env.DB.prepare("UPDATE channels SET purpose = ? WHERE room_id = ?")
    .bind("normal", roomId)
    .run();

  const read = (includeCase: boolean) =>
    withDatabase(env, (db) =>
      db.get(
        sql`SELECT ${personalTargetStatusSql(
          {
            targetType: "message",
            targetId: sql`${id}`,
            accessRoomId: sql`${roomId}`,
          },
          userId,
          { includeDirect: true, includeCase },
        )} AS status`,
      ),
    );
  expect(await read(true)).toEqual({ status: "available" });
  expect(await read(false)).toEqual({ status: "inaccessible" });
});
it("#420 2-8 AC-5・AC-6・AC-8: SQL は部屋と資格を元の削除より先に判定する", async () => {
  const t = await seedTargets(people);
  const { a, b, owner, admin } = people;
  const perms = { includeDirect: true, includeCase: true };
  const status = async (
    targetType: string,
    targetId: string,
    accessRoomId: string,
    viewer: string,
    options = perms,
  ) =>
    withDatabase(env, async (db) =>
      db.get(
        sql`SELECT ${personalTargetStatusSql({ targetType, targetId: sql`${targetId}`, accessRoomId: sql`${accessRoomId}` }, viewer, options)} AS status`,
      ),
    );
  for (const [type, id, room, viewer, expected] of [
    ["channel", t.publicRoom, t.publicRoom, b.userId, "available"],
    ["channel", t.privateRoom, t.privateRoom, a.userId, "available"],
    ["channel", t.privateRoom, t.privateRoom, b.userId, "inaccessible"],
    ["dm", t.dm, t.dm, b.userId, "available"],
    ["dm", t.dm, t.dm, admin.userId, "inaccessible"],
    ["case", t.project.id, t.project.roomId, a.userId, "available"],
    ["case", t.project.id, t.project.roomId, owner.userId, "inaccessible"],
    ["message", t.message, t.privateRoom, a.userId, "available"],
    ["file", t.file, t.privateRoom, a.userId, "available"],
    ["file", t.pending, t.privateRoom, a.userId, "deleted"],
    ["file", t.file, testId("420MISSING"), a.userId, "inaccessible"],
  ] as const)
    expect(await status(type, id, room, viewer)).toEqual({ status: expected });

  expect(
    await status("dm", t.dm, t.dm, a.userId, {
      ...perms,
      includeDirect: false,
    }),
  ).toEqual({ status: "inaccessible" });
  expect(
    await status("case", t.project.id, t.project.roomId, a.userId, {
      ...perms,
      includeCase: false,
    }),
  ).toEqual({ status: "inaccessible" });
  await env.DB.prepare("UPDATE messages SET deleted_at = ? WHERE id = ?")
    .bind(AT, t.message)
    .run();
  for (const [type, id] of [
    ["message", t.message],
    ["file", t.file],
  ] as const) {
    expect(await status(type, id, t.privateRoom, a.userId)).toEqual({
      status: "deleted",
    });
    expect(await status(type, id, t.privateRoom, b.userId)).toEqual({
      status: "inaccessible",
    });
  }
  await env.DB.prepare("UPDATE channels SET deleted_at = ? WHERE room_id = ?")
    .bind(AT, t.privateRoom)
    .run();
  expect(await status("file", t.file, t.privateRoom, a.userId)).toEqual({
    status: "archived",
  });
  expect(await status("file", t.file, t.privateRoom, b.userId)).toEqual({
    status: "inaccessible",
  });
  await env.DB.prepare(
    "UPDATE users SET is_active = 0, deactivated_at = ? WHERE id = ?",
  )
    .bind(AT, a.userId)
    .run();
  expect(await status("channel", t.publicRoom, t.publicRoom, a.userId)).toEqual(
    { status: "inaccessible" },
  );
  expect(
    await status("channel", t.privateRoom, t.privateRoom, a.userId),
  ).toEqual({ status: "inaccessible" });
  expect(await status("dm", t.dm, t.dm, a.userId)).toEqual({
    status: "inaccessible",
  });
});
