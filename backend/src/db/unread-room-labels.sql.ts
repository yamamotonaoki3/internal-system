import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./database";
import { unreadTargetRoomsSql } from "./unread-targets.sql";

const labelFields = {
  roomId: z.string().min(1),
  name: z.string().min(1),
  latestMessageId: z.string().min(1),
  latestMessageAt: z.iso.datetime(),
};

const labelSchema = z.discriminatedUnion("kind", [
  z.object({ ...labelFields, kind: z.literal("channel"), caseId: z.null() }),
  z.object({ ...labelFields, kind: z.literal("direct"), caseId: z.null() }),
  z.object({
    ...labelFields,
    kind: z.literal("case"),
    caseId: z.string().min(1),
  }),
]);

export type UnreadRoomLabel = z.infer<typeof labelSchema>;

/** 件数を取った後にも対象である部屋だけ、一覧に使う名前と最新の投稿を返す */
export async function listUnreadRoomLabelRows(
  db: Database,
  userId: string,
  roomIds: readonly string[],
  includeCase: boolean,
): Promise<UnreadRoomLabel[]> {
  if (roomIds.length === 0) return [];
  const rows = await db.all(sql`
    SELECT t.room_id AS roomId,
      CASE WHEN c.purpose = 'case' THEN 'case' ELSE r.kind END AS kind,
      CASE
        WHEN c.purpose = 'case' THEN k.title
        WHEN r.kind = 'direct' THEN partner.display_name
        ELSE c.name
      END AS name,
      k.id AS caseId, latest.id AS latestMessageId, latest.created_at AS latestMessageAt
    FROM json_each(${JSON.stringify(roomIds)})
    JOIN (${unreadTargetRoomsSql(userId, includeCase)}) t ON t.room_id = json_each.value
    JOIN rooms r ON r.id = t.room_id
    LEFT JOIN channels c ON c.room_id = t.room_id
    LEFT JOIN cases k ON k.channel_id = c.room_id AND c.purpose = 'case'
    LEFT JOIN conversation_members cm ON cm.conversation_id = t.room_id AND cm.user_id <> ${userId}
    LEFT JOIN users partner ON partner.id = cm.user_id
    LEFT JOIN messages latest ON latest.id = (
      SELECT m.id FROM messages m
      WHERE m.room_id = t.room_id
        AND m.sender_id <> ${userId}
        AND m.deleted_at IS NULL
        AND m.parent_message_id IS NULL
      ORDER BY m.id DESC
      LIMIT 1
    )`);
  return z.array(labelSchema).parse(rows);
}
