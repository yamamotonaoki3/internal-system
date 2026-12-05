import { sql } from "drizzle-orm";
import { z } from "zod";
import { ULID_PATTERN } from "../../../shared/ulid-rules";
import type { Database } from "./database";
import type { UnreadCountTarget } from "./unread-counts.sql";
import { unreadTargetRoomsSql } from "./unread-targets.sql";

const roomIdSchema = z.string().regex(ULID_PATTERN);
const labelFields = {
  roomId: roomIdSchema,
  name: z.string().min(1),
  latestMessageId: roomIdSchema,
  latestMessageAt: z.iso.datetime(),
};

const labelSchema = z.discriminatedUnion("kind", [
  z.object({ ...labelFields, kind: z.literal("channel"), caseId: z.null() }),
  z.object({ ...labelFields, kind: z.literal("direct"), caseId: z.null() }),
  z.object({
    ...labelFields,
    kind: z.literal("case"),
    caseId: roomIdSchema,
  }),
]);

export type UnreadRoomLabel = z.infer<typeof labelSchema>;

const authorizedRoomSchema = z.union([
  labelSchema.transform((label) => ({ roomId: label.roomId, label })),
  z
    .object({ roomId: roomIdSchema, latestMessageId: z.null() })
    .transform(({ roomId }) => ({ roomId, label: null })),
]);

type UnreadRoomLabelCandidate = UnreadCountTarget & { hasUnread: boolean };

/** 対象を確かめ直し、ページ境界用の ID と、同じ下限で探した最新の未読の名前を返す。 */
export async function listUnreadRoomLabelRows(
  db: Database,
  userId: string,
  candidates: readonly UnreadRoomLabelCandidate[],
  includeCase: boolean,
): Promise<z.infer<typeof authorizedRoomSchema>[]> {
  if (candidates.length === 0) return [];
  const rows = await db.all(sql`
    SELECT t.room_id AS roomId,
      CASE WHEN c.purpose = 'case' THEN 'case' ELSE r.kind END AS kind,
      CASE
        WHEN c.purpose = 'case' THEN k.title
        WHEN r.kind = 'direct' THEN partner.display_name
        ELSE c.name
      END AS name,
      k.id AS caseId, latest.id AS latestMessageId, latest.created_at AS latestMessageAt
    FROM json_each(${JSON.stringify(candidates)})
    JOIN (${unreadTargetRoomsSql(userId, includeCase)}) t
      ON t.room_id = json_extract(json_each.value, '$.roomId')
    JOIN rooms r ON r.id = t.room_id
    LEFT JOIN channels c ON c.room_id = t.room_id
    LEFT JOIN cases k ON k.channel_id = c.room_id AND c.purpose = 'case'
    LEFT JOIN conversation_members cm ON cm.conversation_id = t.room_id AND cm.user_id <> ${userId}
    LEFT JOIN users partner ON partner.id = cm.user_id
    LEFT JOIN messages latest ON latest.id = CASE
      WHEN json_extract(json_each.value, '$.hasUnread') THEN (
      SELECT m.id FROM messages m
      WHERE m.room_id = t.room_id
        AND m.id > json_extract(json_each.value, '$.lower')
        AND m.sender_id <> ${userId}
        AND m.deleted_at IS NULL
        AND m.parent_message_id IS NULL
      ORDER BY m.id DESC
      LIMIT 1
      ) END
    ORDER BY json_each.key`);
  return z.array(authorizedRoomSchema).parse(rows);
}
