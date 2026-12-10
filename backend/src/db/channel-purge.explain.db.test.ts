import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { testId } from "../../test/role-fixtures";
import {
  nextMessageChunkSql,
  nextPendingAttachmentsSql,
} from "./channel-purge.sql";
import { withDatabase } from "./database";
import { nextRoomIndexIdsSql } from "./search-index.sql";

const ROOM = "01JTEST0000000000000000498";
const OTHER = "01JTEST0000000000000000499";

afterEach(async () => {
  await env.DB.prepare("DELETE FROM search_documents WHERE room_id IN (?, ?)")
    .bind(ROOM, OTHER)
    .run();
});

it("#498 2-6 AC-7（AC-2）: 検索の塊は日時とIDの順で索引から読み、一時ソートを使わない", async () => {
  const insert = (roomId: string, createdAt: string) =>
    env.DB.prepare(
      "INSERT INTO search_documents (kind, ref_id, room_id, created_at, source_body) VALUES ('message', ?, ?, ?, '[UNIT_TEST]#498')",
    ).bind(testId("MESSAGE"), roomId, createdAt);
  await env.DB.batch([
    insert(ROOM, "2026-12-10T04:00:00.000Z"),
    insert(OTHER, "2026-12-10T02:00:00.000Z"),
    insert(ROOM, "2026-12-10T01:00:00.000Z"),
    insert(ROOM, "2026-12-10T03:00:00.000Z"),
  ]);
  await withDatabase(env, async (db) => {
    const query = nextRoomIndexIdsSql(ROOM, 2);
    const rows = await db.all<{ id: number }>(query);
    const expected = await env.DB.prepare(
      "SELECT id FROM search_documents WHERE room_id = ? AND created_at < '2026-12-10T04:00:00.000Z' ORDER BY created_at",
    )
      .bind(ROOM)
      .all<{ id: number }>();
    expect(rows).toEqual(expected.results);
    const plan = await db.all<{ detail: string }>(
      sql`EXPLAIN QUERY PLAN ${query}`,
    );
    const detail = plan.map((row) => row.detail).join("\n");
    expect(detail).toContain("search_documents_room_id_created_at_id_idx");
    expect(detail).not.toMatch(/TEMP B-TREE|SCAN search_documents/i);
  });
});

it("#498 2-6 AC-7（AC-2）: 返信・親・添付・スレッドと部屋の既読は索引を使う", async () => {
  await withDatabase(env, async (db) => {
    const detail = async (statement: ReturnType<typeof sql>) =>
      (await db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${statement}`))
        .map((row) => row.detail)
        .join("\n");
    expect(await detail(nextMessageChunkSql(ROOM, true, 2))).toContain(
      "messages_room_id_id_idx",
    );
    expect(await detail(nextMessageChunkSql(ROOM, false, 2))).toContain(
      "messages_room_id_id_idx",
    );
    expect(await detail(nextPendingAttachmentsSql(ROOM, 2))).toContain(
      "message_attachments_message_id_idx",
    );
    expect(
      await detail(
        sql`DELETE FROM thread_read_positions WHERE parent_message_id = ${ROOM}`,
      ),
    ).toContain("thread_read_positions_parent_message_id_idx");
    const roomReadPlan = await detail(
      sql`DELETE FROM read_positions WHERE room_id = ${ROOM}`,
    );
    expect(roomReadPlan).toContain("read_positions_room_id_idx");
    expect(roomReadPlan).not.toContain("SCAN read_positions");
  });
});
