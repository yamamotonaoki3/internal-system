import { eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  announcementDeletions,
  attachmentStorageOperations,
  channelArchiveEvents,
  channelFolderItems,
  channelMembers,
  channelPurgeViewers,
  channelPurges,
  channels,
  emergencyDeletionRequests,
  messageAttachments,
  messageChangeRequests,
  messageMentions,
  messageReactions,
  messages,
  notifications,
  readPositions,
  rooms,
  threadReadPositions,
} from "../../db/schema";
import { ROLE_IDS } from "../lib/permissions";
import { newUlid } from "../lib/ulid";
import { auditLogInsert } from "./audit-log.repository";
import type { Database } from "./database";
import { roomIndexExistsSql } from "./search-index.sql";

const dbNow = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

export function purgerSql(actorId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM users a JOIN user_role_assignments r ON r.user_id = a.id
    WHERE a.id = ${actorId} AND a.is_active = 1 AND r.role_id = ${ROLE_IDS.globalAdmin} AND r.scope_type = 'company')`;
}

export function channelPurgingSql(roomId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM channel_purges p WHERE p.room_id = ${roomId} AND p.completed_at IS NULL)`;
}

/** 非公開チャンネルについては、削除を確定した時点の参加者だけに知らせる。 */
export function channelDeletedForViewerSql(
  roomId: SQLWrapper,
  viewerId: string,
): SQL {
  return sql`EXISTS (SELECT 1 FROM channel_purges p
    WHERE p.room_id = ${roomId}
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${viewerId} AND u.is_active = 1)
      AND (p.visibility = 'public' OR EXISTS (
        SELECT 1 FROM channel_purge_viewers v
        WHERE v.room_id = p.room_id AND v.user_id = ${viewerId}
      )))`;
}

export type PurgeMarkInput = {
  roomId: string;
  actorId: string;
  version: number;
  reason: string;
  traceId: string;
};

function purgePrerequisite({ roomId, actorId, version }: PurgeMarkInput) {
  return sql`EXISTS (SELECT 1 FROM channels c WHERE c.room_id = ${roomId}
    AND c.deleted_at IS NOT NULL AND c.purpose = 'normal' AND c.version = ${version}
    AND NOT ${channelPurgingSql(sql`c.room_id`)}) AND ${purgerSql(actorId)}`;
}

export function purgeMarkStatements(db: Database, input: PurgeMarkInput) {
  const { roomId, actorId, traceId, reason } = input;
  const condition = purgePrerequisite(input);
  const requestId = newUlid();
  const detailSql = sql`(SELECT json_object(
    'name', c.name,
    'messages', (SELECT count(*) FROM messages m WHERE m.room_id = c.room_id AND m.parent_message_id IS NULL),
    'replies', (SELECT count(*) FROM messages m WHERE m.room_id = c.room_id AND m.parent_message_id IS NOT NULL),
    'reactions', (SELECT count(*) FROM messages m JOIN message_reactions r ON r.message_id = m.id WHERE m.room_id = c.room_id),
    'attachments', (SELECT count(*) FROM message_attachments a WHERE a.room_id = c.room_id),
    'reason', ${reason}) FROM channels c WHERE c.room_id = ${roomId})`;
  return [
    db
      .update(channels)
      .set({
        version: sql`CASE WHEN ${condition} THEN ${channels.version} ELSE NULL END`,
      })
      .where(eq(channels.roomId, roomId)),
    auditLogInsert(
      db,
      {
        actorId,
        action: "channel.purge",
        targetType: "channel",
        targetId: roomId,
        result: "success",
        traceId,
      },
      { onlyWhen: condition, detailSql },
    ),
    db
      .insert(channelPurges)
      .select(
        sql`
      SELECT c.room_id, ${requestId}, c.visibility, ${actorId}, ${dbNow}, NULL, NULL, NULL, NULL, c.room_id, c.deleted_at
      FROM channels c WHERE c.room_id = ${roomId} AND ${condition}
    `,
      )
      .returning({ roomId: channelPurges.roomId }),
    db.insert(channelPurgeViewers).select(sql`
      SELECT m.channel_id, m.user_id FROM channel_members m JOIN channel_purges p ON p.room_id = m.channel_id
      WHERE p.room_id = ${roomId} AND p.request_id = ${requestId} AND p.visibility = 'private'
    `),
  ] as const;
}

export function ownsLeaseSql(roomId: string, token: string) {
  return sql`room_id = ${roomId} AND lease_token = ${token} AND completed_at IS NULL`;
}

export function withLeaseSql(roomId: string, token: string) {
  return sql`EXISTS (SELECT 1 FROM channel_purges WHERE ${ownsLeaseSql(roomId, token)})`;
}

function validPurgeTarget(roomId: string) {
  return sql`EXISTS (SELECT 1 FROM channel_purges p JOIN channels c ON c.room_id = p.guard_room_id
     JOIN rooms r ON r.id = c.room_id
     WHERE p.room_id = ${roomId} AND c.room_id = p.room_id AND r.kind = 'channel' AND c.purpose = 'normal'
       AND c.deleted_at IS NOT NULL AND c.deleted_at = p.guard_archived_at)`;
}

export function assertPurgeLease(
  db: Database,
  roomId: string,
  token: string,
  prerequisite: SQL = validPurgeTarget(roomId),
) {
  return db
    .update(channelPurges)
    .set({
      requestId: sql`CASE WHEN ${channelPurges.leaseUntil} > ${dbNow} AND ${prerequisite} THEN ${channelPurges.requestId} ELSE NULL END`,
    })
    .where(ownsLeaseSql(roomId, token))
    .returning({ roomId: channelPurges.roomId });
}

const valuesOf = (ids: string[]) =>
  sql`SELECT value FROM json_each(${JSON.stringify(ids)})`;

export function nextPendingAttachmentsSql(roomId: string, limit: number) {
  return sql`SELECT id, storage_key AS storageKey FROM message_attachments
    WHERE room_id = ${roomId} AND message_id IS NULL ORDER BY id LIMIT ${limit}`;
}

export function nextMessageChunkSql(
  roomId: string,
  replies: boolean,
  limit: number,
) {
  const thread = replies
    ? sql`parent_message_id IS NOT NULL`
    : sql`parent_message_id IS NULL`;
  return sql`SELECT id FROM messages WHERE room_id = ${roomId} AND ${thread} ORDER BY id LIMIT ${limit}`;
}

export function attachmentsOfSql(roomId: string, messageIds: string[]) {
  return sql`SELECT id, storage_key AS storageKey FROM message_attachments
    WHERE room_id = ${roomId} AND message_id IN (${valuesOf(messageIds)})`;
}

export function deletePendingAttachmentsStatement(
  db: Database,
  roomId: string,
  token: string,
  ids: string[],
) {
  return db.delete(messageAttachments)
    .where(sql`${messageAttachments.roomId} = ${roomId}
    AND ${messageAttachments.messageId} IS NULL AND ${messageAttachments.id} IN (${valuesOf(ids)})
    AND ${withLeaseSql(roomId, token)}`);
}

export function deleteMessageStatements(
  db: Database,
  roomId: string,
  token: string,
  ids: string[],
  attachmentIds: string[],
) {
  const relatedIds = sql`SELECT id FROM messages WHERE room_id = ${roomId} AND id IN (${valuesOf(ids)})`;
  const lease = withLeaseSql(roomId, token);
  const related = (messageId: SQL) =>
    sql`${messageId} IN (${relatedIds}) AND ${lease}`;
  return [
    db
      .delete(messageReactions)
      .where(related(sql`${messageReactions.messageId}`)),
    db
      .delete(messageMentions)
      .where(related(sql`${messageMentions.messageId}`)),
    db
      .delete(messageChangeRequests)
      .where(related(sql`${messageChangeRequests.messageId}`)),
    db
      .delete(emergencyDeletionRequests)
      .where(related(sql`${emergencyDeletionRequests.messageId}`)),
    db
      .delete(announcementDeletions)
      .where(related(sql`${announcementDeletions.messageId}`)),
    db
      .delete(threadReadPositions)
      .where(related(sql`${threadReadPositions.parentMessageId}`)),
    db.delete(messageAttachments)
      .where(sql`${messageAttachments.roomId} = ${roomId}
      AND ${messageAttachments.id} IN (${valuesOf(attachmentIds)}) AND ${related(sql`${messageAttachments.messageId}`)}`),
    db
      .delete(messages)
      .where(
        sql`${messages.roomId} = ${roomId} AND ${messages.id} IN (${valuesOf(ids)}) AND ${lease}`,
      ),
  ] as const;
}

export function deletePurgeStorageStatement(
  db: Database,
  roomId: string,
  token: string,
  keys: string[],
) {
  return db.delete(attachmentStorageOperations)
    .where(sql`${attachmentStorageOperations.roomId} = ${roomId}
    AND ${attachmentStorageOperations.state} = 'cleanup' AND ${attachmentStorageOperations.storageKey} IN (${valuesOf(keys)})
    AND ${withLeaseSql(roomId, token)}`);
}

export function purgeFinalStatements(
  db: Database,
  roomId: string,
  token: string,
) {
  const lease = withLeaseSql(roomId, token);
  const contentsGone = sql`NOT ${roomIndexExistsSql(roomId)}
    AND NOT EXISTS (SELECT 1 FROM attachment_storage_operations WHERE room_id = ${roomId})
    AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE room_id = ${roomId})
    AND NOT EXISTS (SELECT 1 FROM messages WHERE room_id = ${roomId})`;
  const channelAndRoomGone = sql`NOT EXISTS (SELECT 1 FROM channels WHERE room_id = ${roomId})
    AND NOT EXISTS (SELECT 1 FROM rooms WHERE id = ${roomId})`;
  return [
    assertPurgeLease(
      db,
      roomId,
      token,
      sql`${validPurgeTarget(roomId)} AND ${contentsGone}`,
    ),
    db
      .delete(readPositions)
      .where(sql`${readPositions.roomId} = ${roomId} AND ${lease}`),
    db
      .delete(channelMembers)
      .where(sql`${channelMembers.channelId} = ${roomId} AND ${lease}`),
    db
      .delete(channelFolderItems)
      .where(sql`${channelFolderItems.channelId} = ${roomId} AND ${lease}`),
    db
      .delete(channelArchiveEvents)
      .where(sql`${channelArchiveEvents.channelId} = ${roomId} AND ${lease}`),
    db
      .delete(channels)
      .where(
        sql`${channels.roomId} = ${roomId} AND ${channels.deletedAt} IS NOT NULL AND ${lease}`,
      ),
    db
      .delete(rooms)
      .where(
        sql`${rooms.id} = ${roomId} AND ${lease} AND NOT EXISTS (SELECT 1 FROM channels WHERE room_id = ${roomId})`,
      ),
    db.insert(notifications)
      .select(sql`SELECT ${newUlid()}, requested_by, 'channel.purge_completed', NULL, NULL, room_id, ${dbNow}, NULL
      FROM channel_purges WHERE ${ownsLeaseSql(roomId, token)} AND ${channelAndRoomGone}`),
    db
      .update(channelPurges)
      .set({
        completedAt: dbNow,
        leaseUntil: null,
        leaseToken: null,
        requestId: sql`CASE WHEN ${channelAndRoomGone} THEN ${channelPurges.requestId} ELSE NULL END`,
      })
      .where(ownsLeaseSql(roomId, token))
      .returning({ roomId: channelPurges.roomId }),
  ] as const;
}
