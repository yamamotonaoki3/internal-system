import { sql } from "drizzle-orm";
import type { Database } from "./database";
import { unreadTargetRoomsSql } from "./unread-targets.sql";

export type ReadAllRoom = { roomId: string; lastReadMessageId: string };

/** 表示時の上限まで、書き込みの時点でも未読の対象である部屋だけを進める */
export async function advanceReadPositionsUpTo(
  db: Database,
  input: {
    userId: string;
    includeCase: boolean;
    rooms: readonly ReadAllRoom[];
    now: string;
  },
): Promise<number> {
  const { userId, includeCase, rooms, now } = input;
  // 部屋の組を一つの値として束縛し、部屋数に関わらず条件付き upsert 1 文で進める。
  const result = await db.run(sql`
    INSERT INTO read_positions (user_id, room_id, last_read_message_id, updated_at)
    SELECT ${userId}, t.room_id, json_extract(json_each.value, '$.lastReadMessageId'), ${now}
    FROM json_each(${JSON.stringify(rooms)})
    JOIN (${unreadTargetRoomsSql(userId, includeCase)}) t
      ON t.room_id = json_extract(json_each.value, '$.roomId')
    WHERE EXISTS (
      SELECT 1 FROM messages m
      WHERE m.id = json_extract(json_each.value, '$.lastReadMessageId')
        AND m.room_id = t.room_id
    )
    ON CONFLICT (user_id, room_id) DO UPDATE SET
      last_read_message_id = excluded.last_read_message_id,
      updated_at = excluded.updated_at
    WHERE excluded.last_read_message_id > read_positions.last_read_message_id`);
  return result.meta.changes;
}
