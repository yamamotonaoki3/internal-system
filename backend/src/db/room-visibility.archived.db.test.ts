import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  AT,
  cleanupPersonalSpace,
  seedPeople,
  seedTargets,
} from "../../test/personal-space-fixtures";
import { withDatabase } from "./database";
import { roomArchivedForViewer, roomViewableBy } from "./room-visibility.sql";
import { personalItems } from "../../db/schema";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it("#420 2-8 AC-5・AC-8: 通常の閲覧とアーカイブの表示は排他的", async () => {
  const t = await seedTargets(people);
  const { a, b, admin } = people;
  const status = async (roomId: string, viewer: string) =>
    withDatabase(env, (db) =>
      db.get(
        sql`SELECT ${roomViewableBy(sql`${roomId}`, viewer)} AS readable, ${roomArchivedForViewer(sql`${roomId}`, viewer)} AS archived`,
      ),
    );
  for (const [room, viewer, readable] of [
    [t.publicRoom, b.userId, 1],
    [t.privateRoom, a.userId, 1],
    [t.privateRoom, b.userId, 0],
    [t.dm, b.userId, 1],
    [t.dm, admin.userId, 0],
  ] as const)
    expect(await status(room, viewer)).toEqual({ readable, archived: 0 });
  await env.DB.prepare(
    "UPDATE channels SET deleted_at = ? WHERE room_id IN (?, ?)",
  )
    .bind(AT, t.publicRoom, t.privateRoom)
    .run();
  expect(await status(t.publicRoom, b.userId)).toEqual({
    readable: 0,
    archived: 1,
  });
  expect(await status(t.privateRoom, a.userId)).toEqual({
    readable: 0,
    archived: 1,
  });
  expect(await status(t.privateRoom, b.userId)).toEqual({
    readable: 0,
    archived: 0,
  });
  await env.DB.prepare(
    "UPDATE users SET is_active = 0, deactivated_at = ? WHERE id = ?",
  )
    .bind(AT, a.userId)
    .run();
  expect(await status(t.privateRoom, a.userId)).toEqual({
    readable: 0,
    archived: 0,
  });
  expect(await status(t.dm, a.userId)).toEqual({ readable: 0, archived: 0 });
  expect(
    new SQLiteSyncDialect().sqlToQuery(
      roomArchivedForViewer(sql`${personalItems.accessRoomId}`, a.userId),
    ).sql,
  ).toContain('"personal_items"."access_room_id"');
});
