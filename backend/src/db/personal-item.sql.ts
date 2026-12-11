import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  PERSONAL_UNFILED,
  type PersonalTargetType,
} from "../../../shared/personal-space-rules";
import { caseRoomListable } from "./case-room.sql";
import { channelDeletedForViewerSql } from "./channel-purge.sql";
import {
  directRoomListable,
  roomArchivedForViewer,
  roomViewableBy,
} from "./room-visibility.sql";

export type PersonalRoomPermissions = {
  includeDirect: boolean;
  includeCase: boolean;
};
export type PersonalItemsRead = PersonalRoomPermissions & {
  folder: string;
  limit: number;
  beforeId?: string;
};
export type PersonalItemRegistration = PersonalRoomPermissions & {
  targetType: PersonalTargetType;
  targetId: string;
  folderId: string | null;
};

type Target = {
  targetType: string | SQLWrapper;
  targetId: SQLWrapper;
  accessRoomId: SQLWrapper;
};

function liveTargetSql({ targetType, targetId, accessRoomId }: Target): SQL {
  return sql`CASE ${targetType}
    WHEN 'channel' THEN EXISTS (SELECT 1 FROM channels tc WHERE tc.room_id = ${targetId}
      AND tc.room_id = ${accessRoomId} AND tc.purpose <> 'case' AND tc.deleted_at IS NULL)
    WHEN 'dm' THEN EXISTS (SELECT 1 FROM conversations td WHERE td.room_id = ${targetId} AND td.room_id = ${accessRoomId})
    WHEN 'case' THEN EXISTS (SELECT 1 FROM cases tk WHERE tk.id = ${targetId} AND tk.channel_id = ${accessRoomId})
    WHEN 'message' THEN EXISTS (SELECT 1 FROM messages tm WHERE tm.id = ${targetId}
      AND tm.room_id = ${accessRoomId} AND tm.deleted_at IS NULL)
    WHEN 'file' THEN EXISTS (SELECT 1 FROM message_attachments ta JOIN messages am ON am.id = ta.message_id
      WHERE ta.id = ${targetId} AND ta.room_id = ${accessRoomId} AND am.room_id = ta.room_id
        AND ta.deleted_at IS NULL AND am.deleted_at IS NULL)
    ELSE 0 END`;
}

export function personalTargetStatusSql(
  target: Target,
  viewer: string,
  perms: PersonalRoomPermissions,
): SQL {
  const room = target.accessRoomId;
  const casePermission = perms.includeCase
    ? sql`1 = 1`
    : sql`(${target.targetType} <> 'case'
    AND ${caseRoomListable(room, false)} AND NOT EXISTS (
      SELECT 1 FROM channels ck WHERE ck.room_id = ${room} AND ck.purpose = 'case'))`;
  return sql`CASE
    WHEN NOT (${directRoomListable(room, perms.includeDirect)} AND ${casePermission}) THEN 'inaccessible'
    WHEN NOT ${roomViewableBy(room, viewer)} THEN
      CASE
        WHEN ${channelDeletedForViewerSql(room, viewer)} THEN 'deleted'
        WHEN ${roomArchivedForViewer(room, viewer)} THEN 'archived'
        ELSE 'inaccessible'
      END
    WHEN ${liveTargetSql(target)} THEN 'available'
    ELSE 'deleted' END`;
}

function targetRoomSql(type: PersonalTargetType, id: string): SQL {
  switch (type) {
    case "channel":
    case "dm":
      return sql`${id}`;
    case "case":
      return sql`(SELECT rk.channel_id FROM cases rk WHERE rk.id = ${id})`;
    case "message":
      return sql`(SELECT rm.room_id FROM messages rm WHERE rm.id = ${id})`;
    case "file":
      return sql`(SELECT ra.room_id FROM message_attachments ra WHERE ra.id = ${id})`;
  }
}

function personalItemRegistrationSelect(
  userId: string,
  input: PersonalItemRegistration,
  selection: SQL,
): SQL {
  const { targetType, targetId, folderId } = input;
  const folderAllowed =
    folderId === null
      ? sql`1 = 1`
      : sql`EXISTS (
    SELECT 1 FROM personal_folders pf WHERE pf.id = ${folderId} AND pf.user_id = ${userId})`;
  return sql`WITH target AS MATERIALIZED (SELECT ${targetRoomSql(targetType, targetId)} AS room_id)
    SELECT ${selection} FROM target
    WHERE target.room_id IS NOT NULL AND ${folderAllowed}
      AND ${personalTargetStatusSql({ targetType, targetId: sql`${targetId}`, accessRoomId: sql`target.room_id` }, userId, input)} = 'available'`;
}

export function personalItemRegistrationExists(
  userId: string,
  input: PersonalItemRegistration,
): SQL {
  return sql`EXISTS (${personalItemRegistrationSelect(userId, input, sql`1`)})`;
}

export function personalItemInsertSource(
  userId: string,
  id: string,
  input: PersonalItemRegistration,
): SQL {
  const { targetType, targetId, folderId } = input;
  return personalItemRegistrationSelect(
    userId,
    input,
    sql`${id}, ${userId}, ${targetType}, ${targetId}, target.room_id, ${folderId}, ${new Date().toISOString()}`,
  );
}

const roomKind = sql`CASE WHEN k.id IS NOT NULL THEN 'case'
  WHEN c.room_id IS NOT NULL THEN 'channel' ELSE 'direct' END`;
const roomName = sql`CASE WHEN k.id IS NOT NULL THEN k.case_number || ' ' || k.title
  ELSE COALESCE(c.name, partner.display_name) END`;

function messageDestinationSql(): SQL {
  return sql`json_object('roomId', p.access_room_id, 'roomKind', ${roomKind},
    'messageId', m.id, 'parentMessageId', m.parent_message_id)`;
}

function displaySql(): SQL {
  return sql`CASE p.target_type
    WHEN 'channel' THEN json_object('name', c.name, 'visibility', c.visibility)
    WHEN 'dm' THEN json_object('partnerDisplayName', partner.display_name,
      'partnerRetired', json(CASE WHEN partner.is_active = 0 THEN 'true' ELSE 'false' END))
    WHEN 'case' THEN json_object('caseNumber', k.case_number, 'title', k.title)
    WHEN 'message' THEN json_object('roomName', ${roomName}, 'roomKind', ${roomKind},
      'authorDisplayName', m.sender_display_name, 'createdAt', m.created_at,
      'isReply', json(CASE WHEN m.parent_message_id IS NOT NULL THEN 'true' ELSE 'false' END),
      'hasAttachments', json(CASE WHEN EXISTS (SELECT 1 FROM message_attachments ma
        WHERE ma.message_id = m.id AND ma.deleted_at IS NULL) THEN 'true' ELSE 'false' END))
    WHEN 'file' THEN json_object('name', a.original_name, 'roomName', ${roomName}, 'roomKind', ${roomKind}) END`;
}

function destinationSql(): SQL {
  return sql`CASE p.target_type
    WHEN 'channel' THEN json_object('channelId', p.target_id)
    WHEN 'case' THEN json_object('caseId', p.target_id)
    WHEN 'dm' THEN json_object('roomId', p.target_id)
    WHEN 'message' THEN ${messageDestinationSql()}
    WHEN 'file' THEN json_set(${messageDestinationSql()}, '$.attachmentId', p.target_id) END`;
}

export function personalItemsSelect(
  userId: string,
  options: PersonalItemsRead,
): SQL {
  const { folder, limit, beforeId } = options;
  const scope =
    folder === PERSONAL_UNFILED
      ? sql`pi.folder_id IS NULL`
      : sql`pi.folder_id = ${folder}`;
  const before = beforeId === undefined ? sql`` : sql`AND pi.id < ${beforeId}`;
  const status = personalTargetStatusSql(
    {
      targetType: sql`selected.target_type`,
      targetId: sql`selected.target_id`,
      accessRoomId: sql`selected.access_room_id`,
    },
    userId,
    options,
  );
  // 先に対象ページを索引から切り出す。閲覧資格のなくなった行は表示用の結合にも渡さない。
  return sql`WITH selected AS MATERIALIZED (
      SELECT pi.id, pi.target_type, pi.target_id, pi.access_room_id, pi.folder_id, pi.created_at
      FROM personal_items pi WHERE pi.user_id = ${userId} AND ${scope} ${before}
      ORDER BY pi.id DESC LIMIT ${limit + 1}
    ), statuses AS MATERIALIZED (SELECT selected.*, ${status} AS source_status FROM selected)
    SELECT p.id AS itemId, p.target_type AS targetType, p.target_id AS targetId, p.folder_id AS folderId,
      p.created_at AS registeredAt, p.source_status AS sourceStatus,
      CASE WHEN p.source_status = 'available' THEN ${displaySql()} END AS display,
      CASE WHEN p.source_status = 'available' AND p.target_type = 'message' THEN m.body END AS storedBody,
      CASE WHEN p.source_status = 'available' THEN ${destinationSql()} END AS destination
    FROM statuses p
    LEFT JOIN channels c ON p.source_status = 'available' AND c.room_id = p.access_room_id
    LEFT JOIN cases k ON p.source_status = 'available' AND k.channel_id = p.access_room_id
    LEFT JOIN message_attachments a ON p.source_status = 'available' AND p.target_type = 'file' AND a.id = p.target_id
    LEFT JOIN messages m ON p.source_status = 'available' AND m.id = CASE p.target_type
      WHEN 'message' THEN p.target_id WHEN 'file' THEN a.message_id END
    LEFT JOIN users partner ON p.source_status = 'available' AND partner.id = (
      SELECT pm.user_id FROM conversation_members pm
      WHERE pm.conversation_id = p.access_room_id AND pm.user_id <> ${userId}
      ORDER BY pm.user_id LIMIT 1)
    ORDER BY p.id DESC`;
}
