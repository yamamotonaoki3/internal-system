import { sql, SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
  channels,
  messageChangeRequests,
  messages,
  PENDING_CHANGE_REQUEST_INDEX,
  users,
} from "../../db/schema";
import {
  CHANGE_REQUEST_KINDS,
  MARK_KINDS,
  type ChangeRequestKind,
} from "../../../shared/announcement-rules";
import { toPage, type CursorPayload } from "../lib/cursor";
import { redact } from "../lib/logger/logger";
import { isUlid, type Ulid } from "../lib/ulid";
import {
  departmentOwnerSql,
  globalAdminSql,
} from "./announcement-moderation.sql";
import type { AuditDetail } from "./audit-log.repository";
import type { Database } from "./database";
import { announcementDepartmentMessages } from "./department-deactivation.sql";
import { emergencyDeletionMarksSql } from "./emergency-deletion.sql";
import { roomViewableBy } from "./room-visibility.sql";

export function changeRequestCreatable(input: {
  messageId: string;
  roomId: string;
  userId: string;
  kind: ChangeRequestKind;
}): SQL {
  const admin = globalAdminSql(input.userId);
  return sql`EXISTS (
    SELECT 1 FROM messages m
    JOIN channels c ON c.room_id = m.room_id
    JOIN departments d ON d.id = c.department_id
    WHERE m.id = ${input.messageId} AND m.room_id = ${input.roomId}
      AND m.deleted_at IS NULL AND m.sender_id <> ${input.userId}
      AND c.purpose = 'announcement' AND c.deleted_at IS NULL AND d.is_active = 1
      AND ${roomViewableBy(sql`m.room_id`, input.userId)}
      AND ((${input.kind} = 'edit' AND ${admin})
        OR (NOT ${admin} AND ${departmentOwnerSql(input.userId, sql`c.department_id`)}))
  )`;
}

const request = alias(messageChangeRequests, "r");
const message = alias(messages, "m");
const channel = alias(channels, "c");
const requester = alias(users, "requester");

function fullAudienceSql(viewerId: string): SQL {
  return sql`(${globalAdminSql(viewerId)} OR ${departmentOwnerSql(viewerId, sql`${channel.departmentId}`)}
    OR ${message.senderId} = ${viewerId})`;
}

function changeRequestAudienceSql(viewerId: string): SQL {
  return sql`${roomViewableBy(sql`${message.roomId}`, viewerId)}
    AND ${channel.purpose} = 'announcement' AND ${message.deletedAt} IS NULL AND ${request.status} = 'pending'
    AND (${fullAudienceSql(viewerId)} OR ${request.requestedBy} = ${viewerId})`;
}

const flag = z.literal([0, 1]).transform((value) => value === 1);
const audienceSchema = z.object({
  visible: flag,
  announcement: flag,
  full: flag,
  own: flag,
});
const detailSchema = z.object({
  id: z.string(),
  kind: z.enum(CHANGE_REQUEST_KINDS),
  reason: z.string().nullable(),
  createdAt: z.string(),
  requesterId: z.string(),
  requesterName: z.string(),
});

export async function readChangeRequestsForViewer(
  db: Database,
  { messageId, viewerId }: { messageId: string; viewerId: string },
) {
  const [audience, rows] = await db.batch([
    db
      .select({
        visible: roomViewableBy(sql`${message.roomId}`, viewerId).as("visible"),
        announcement: sql`COALESCE(${channel.purpose} = 'announcement', 0)`.as(
          "announcement",
        ),
        full: sql`COALESCE(${fullAudienceSql(viewerId)}, 0)`.as("full"),
        own: sql`EXISTS (SELECT 1 FROM message_change_requests own_request
        WHERE own_request.message_id = ${sql`${message.id}`} AND own_request.requested_by = ${viewerId})`.as(
          "own",
        ),
      })
      .from(message)
      .leftJoin(channel, sql`${channel.roomId} = ${message.roomId}`)
      .where(sql`${message.id} = ${messageId}`),
    db
      .select({
        id: request.id,
        kind: request.kind,
        reason: request.reason,
        createdAt: request.createdAt,
        requesterId: sql`${requester.id}`.as("requester_id"),
        requesterName: sql`${requester.displayName}`.as("requester_name"),
      })
      .from(request)
      .innerJoin(message, sql`${message.id} = ${request.messageId}`)
      .innerJoin(channel, sql`${channel.roomId} = ${message.roomId}`)
      .innerJoin(requester, sql`${requester.id} = ${request.requestedBy}`)
      .where(
        sql`${request.messageId} = ${messageId} AND ${changeRequestAudienceSql(viewerId)}`,
      )
      .orderBy(request.createdAt, request.id),
  ]);
  return {
    audience:
      audience[0] === undefined ? null : audienceSchema.parse(audience[0]),
    items: z
      .array(detailSchema)
      .parse(rows)
      .map(({ requesterId, requesterName, ...row }) => ({
        ...row,
        requestedBy: { id: requesterId, displayName: requesterName },
      })),
  };
}

const markSchema = z.object({
  messageId: z.custom<Ulid>(isUlid),
  kind: z.enum(MARK_KINDS),
});

export async function listRoomChangeRequestMarks(
  db: Database,
  {
    roomId,
    viewerId,
    limit,
    cursor,
  }: {
    roomId: string;
    viewerId: string;
    limit: number;
    cursor?: CursorPayload | undefined;
  },
) {
  const boundary =
    cursor === undefined
      ? sql``
      : sql`WHERE (kind, messageId) < (${cursor.v}, ${cursor.id})`;
  // 未処理の行を探すときは、対応済みも含む依頼者の索引から読まない。
  const rows = await db.all(sql`
    SELECT messageId, kind FROM (
      SELECT r.message_id AS messageId, r.kind FROM messages m
      JOIN message_change_requests r INDEXED BY ${sql.identifier(PENDING_CHANGE_REQUEST_INDEX)} ON r.message_id = m.id
      JOIN channels c ON c.room_id = m.room_id
      WHERE m.room_id = ${roomId} AND ${changeRequestAudienceSql(viewerId)}
      UNION ALL
      ${emergencyDeletionMarksSql(roomId, viewerId, fullAudienceSql(viewerId))}
    ) ${boundary}
    ORDER BY kind DESC, messageId DESC LIMIT ${limit + 1}`);
  return toPage(
    z.array(markSchema).parse(rows),
    limit,
    ({ kind, messageId }) => ({ v: kind, id: messageId }),
  );
}

function pendingOf(messageId: string): SQL {
  return sql`message_id = ${messageId} AND status = 'pending'`;
}

export function pendingAnnouncementRequests(messageId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM messages m JOIN channels c ON c.room_id = m.room_id
      WHERE m.id = ${messageId} AND c.purpose = 'announcement')
    AND EXISTS (SELECT 1 FROM message_change_requests WHERE ${pendingOf(messageId)})`;
}

export function resolvePendingChangeRequests(
  db: Database,
  input: { messageId: string; resolvedAt: string; onlyWhen: SQL },
) {
  return db
    .update(messageChangeRequests)
    .set({ status: "resolved", resolvedAt: input.resolvedAt })
    .where(sql`${pendingOf(input.messageId)} AND ${input.onlyWhen}`);
}

function pendingDepartmentChangeRequests(id: string): SQL {
  return sql`message_id IN (${announcementDepartmentMessages(id)}) AND status = 'pending'`;
}

export function pendingDepartmentChangeRequestCount(id: string): SQL {
  return sql`(SELECT count(*) FROM message_change_requests WHERE ${pendingDepartmentChangeRequests(id)})`;
}

export function voidPendingChangeRequestsOfDepartment(
  db: Database,
  id: string,
  closedAt: string,
) {
  return db
    .update(messageChangeRequests)
    .set({ status: "void", closedAt })
    .where(pendingDepartmentChangeRequests(id));
}

export function resolvedRequestIdsDetail(
  messageId: string,
  baseDetail: AuditDetail | SQL,
): SQL {
  const base =
    baseDetail instanceof SQL
      ? baseDetail
      : sql`${JSON.stringify(redact(baseDetail))}`;
  const ids = sql`(SELECT group_concat(pending.id, ',') FROM (
    SELECT id FROM message_change_requests WHERE ${pendingOf(messageId)} ORDER BY id
  ) pending)`;
  return sql`CASE WHEN ${ids} IS NULL THEN ${base} ELSE json_set(${base}, '$.resolvedRequestIds', ${ids}) END`;
}
