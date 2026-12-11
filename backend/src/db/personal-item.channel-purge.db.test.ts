import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import {
  cleanupPurgeScenario,
  seedPurgeView,
  seedPurgeViewers,
} from "../../test/channel-purge-fixtures";
import { testId } from "../../test/role-fixtures";
import { withDatabase } from "./database";
import { personalTargetStatusSql } from "./personal-item.sql";

const rooms = new Set<string>();
afterEach(async () => {
  await cleanupPurgeScenario(rooms);
  rooms.clear();
});

it.each([
  ["archived", "archived"],
  ["deleting", "deleted"],
  ["deleted", "deleted"],
] as const)(
  "#498 2-6 AC-7（AC-5）: 部屋の状態が %s の登録には、確定時の参加者にだけ %s を返す",
  async (state, status) => {
    const { member, outsider } = await seedPurgeViewers();
    const roomId = await seedPurgeView(rooms, {
      actor: member.userId,
      visibility: "private",
      state,
      viewers: [member.userId],
    });
    await withDatabase(env, async (db) => {
      for (const type of ["channel", "message", "file"]) {
        const target = {
          targetType: type,
          targetId: sql`${type === "channel" ? roomId : testId("498ITEM")}`,
          accessRoomId: sql`${roomId}`,
        };
        for (const [viewer, expected] of [
          [member.userId, status],
          [outsider.userId, "inaccessible"],
        ] as const) {
          const query = personalTargetStatusSql(target, viewer, {
            includeCase: false,
            includeDirect: false,
          });
          expect(await db.get(sql`SELECT ${query} AS status`)).toEqual({
            status: expected,
          });
        }
      }
    });
  },
);
