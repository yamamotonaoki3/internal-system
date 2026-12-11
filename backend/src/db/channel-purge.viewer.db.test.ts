import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import {
  cleanupPurgeScenario,
  seedPurgeView,
  seedPurgeViewers,
} from "../../test/channel-purge-fixtures";
import { testId } from "../../test/role-fixtures";
import { channelDeletedForViewerSql } from "./channel-purge.sql";
import { withDatabase } from "./database";

const rooms = new Set<string>();
afterEach(async () => {
  await cleanupPurgeScenario(rooms);
  rooms.clear();
});

it("#498 2-6 AC-7（AC-5）: 公開は有効な社員、非公開は確定時の有効な参加者だけに削除を知らせる", async () => {
  const { member, outsider, inactive } = await seedPurgeViewers();
  const actor = member.userId;
  const publicRoom = await seedPurgeView(rooms, {
    actor,
    visibility: "public",
    state: "deleting",
  });
  const privateRoom = await seedPurgeView(rooms, {
    actor,
    visibility: "private",
    state: "deleted",
    viewers: [member.userId, inactive.userId],
  });
  await seedPurgeView(rooms, {
    actor,
    visibility: "private",
    state: "deleting",
    viewers: [outsider.userId],
  });
  await env.DB.prepare(
    "UPDATE users SET is_active = 0, deactivated_at = ? WHERE id = ?",
  )
    .bind("2026-12-10T01:00:00.000Z", inactive.userId)
    .run();
  await withDatabase(env, async (db) => {
    const state = (roomId: string, viewer: string) =>
      db.get(
        sql`SELECT ${channelDeletedForViewerSql(sql`${roomId}`, viewer)} AS deleted`,
      );
    for (const [room, viewer, deleted] of [
      [publicRoom, outsider.userId, 1],
      [privateRoom, member.userId, 1],
      [privateRoom, outsider.userId, 0],
      [publicRoom, inactive.userId, 0],
      [privateRoom, inactive.userId, 0],
      [publicRoom, testId("498NONE"), 0],
      [testId("498NONE"), member.userId, 0],
    ] as const)
      expect(await state(room, viewer)).toEqual({ deleted });
  });
});
