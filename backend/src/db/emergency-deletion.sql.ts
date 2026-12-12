import { eq, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
  EMERGENCY_DELETION_MARK,
  EMERGENCY_DELETION_STATUSES,
  type EmergencyDeletionScope,
  type EmergencyDeletionStatus,
} from "../../../shared/announcement-rules";
import {
  channels,
  emergencyDeletionRequests,
  messages,
  PENDING_EMERGENCY_DELETION_INDEX,
  users,
} from "../../db/schema";
import { afterCursor, toPage, type CursorPayload } from "../lib/cursor";
import { isUlid, type Ulid } from "../lib/ulid";
import {
  departmentOwnerSql,
  globalAdminSql,
} from "./announcement-moderation.sql";
import type { Database } from "./database";
import { announcementDepartmentMessages } from "./department-deactivation.sql";
import { globalAdminRecipientsUnchanged } from "./global-admin-recipients.sql";
import { fromStoredBody } from "./message-body";
import { roomViewableBy } from "./room-visibility.sql";

export function emergencyDeletionCreatable(input: {
  messageId: string;
  roomId: string;
  userId: string;
  recipientIds: readonly string[];
}): SQL {
  return sql`EXISTS (
    SELECT 1 FROM messages m
    JOIN channels c ON c.room_id = m.room_id
    JOIN departments d ON d.id = c.department_id
    WHERE m.id = ${input.messageId} AND m.room_id = ${input.roomId}
      AND m.deleted_at IS NULL AND m.sender_id <> ${input.userId}
      AND c.purpose = 'announcement' AND c.deleted_at IS NULL AND d.is_active = 1
      AND ${roomViewableBy(sql`m.room_id`, input.userId)}
      AND NOT ${globalAdminSql(input.userId)}
      AND ${departmentOwnerSql(input.userId, sql`c.department_id`)}
  ) AND ${globalAdminRecipientsUnchanged(input.userId, input.recipientIds)}`;
}

export function emergencyDeletionCancellable(input: {
  userId: string;
  recipientIds: readonly string[];
}): SQL {
  return sql`${emergencyDeletionRequests.status} = 'pending'
    AND ${emergencyDeletionRequests.requestedBy} = ${input.userId}
    AND EXISTS (SELECT 1 FROM users actor WHERE actor.id = ${input.userId} AND actor.is_active = 1)
    AND ${globalAdminRecipientsUnchanged(input.userId, input.recipientIds)}`;
}

export function emergencyDeletionRejectable(userId: string): SQL {
  return sql`${emergencyDeletionRequests.status} = 'pending' AND ${globalAdminSql(userId)}`;
}

export function emergencyDeletionApprovable(input: {
  messageId: string;
  userId: string;
}): SQL {
  return sql`${emergencyDeletionRejectable(input.userId)}
    AND ${emergencyDeletionRequests.messageId} = ${input.messageId}
    AND EXISTS (
      SELECT 1 FROM messages m
      JOIN channels c ON c.room_id = m.room_id
      JOIN departments d ON d.id = c.department_id
      WHERE m.id = ${input.messageId} AND m.deleted_at IS NULL
        AND c.purpose = 'announcement' AND c.deleted_at IS NULL AND d.is_active = 1
    )`;
}

/** 更新先が消えたときも、NOT NULL 違反で続く通知と監査を取り消す。 */
export function assertEmergencyDeletionExists(
  db: Database,
  input: { id: string; messageId: string; userId: string; now: string },
) {
  const table = emergencyDeletionRequests;
  return db.insert(table).select(
    db
      .select({
        id: sql`${input.id}`.as(table.id.name),
        messageId: sql`${input.messageId}`.as(table.messageId.name),
        requestedBy: sql`${input.userId}`.as(table.requestedBy.name),
        reason: sql`' '`.as(table.reason.name),
        status: sql`NULL`.as(table.status.name),
        decidedBy: sql`NULL`.as(table.decidedBy.name),
        decidedAt: sql`NULL`.as(table.decidedAt.name),
        rejectReason: sql`NULL`.as(table.rejectReason.name),
        closedAt: sql`NULL`.as(table.closedAt.name),
        createdAt: sql`${input.now}`.as(table.createdAt.name),
      })
      .from(sql`(SELECT 1)`)
      .where(
        sql`NOT EXISTS (SELECT 1 FROM ${table} WHERE ${table.id} = ${input.id})`,
      ),
  );
}

export function voidPendingEmergencyRequests(
  db: Database,
  {
    messageId,
    closedAt,
    onlyWhen,
  }: { messageId: string; closedAt: string; onlyWhen: SQL },
) {
  return voidEmergencyRequests(
    db,
    closedAt,
    sql`message_id = ${messageId} AND ${onlyWhen}`,
  );
}

function pendingEmergencyRequests(scope: SQL): SQL {
  return sql`status = 'pending' AND (${scope})`;
}

function voidEmergencyRequests(db: Database, closedAt: string, scope: SQL) {
  return db
    .update(emergencyDeletionRequests)
    .set({ status: "void", closedAt })
    .where(pendingEmergencyRequests(scope));
}

function emergencyDepartmentScope(id: string): SQL {
  return sql`message_id IN (${announcementDepartmentMessages(id)})`;
}

export function pendingDepartmentEmergencyDeletionCount(id: string): SQL {
  return sql`(SELECT count(*) FROM emergency_deletion_requests WHERE
    ${pendingEmergencyRequests(emergencyDepartmentScope(id))})`;
}

export function voidPendingEmergencyRequestsOfDepartment(
  db: Database,
  id: string,
  closedAt: string,
) {
  return voidEmergencyRequests(db, closedAt, emergencyDepartmentScope(id));
}

export function emergencyDeletionMarksSql(
  roomId: string,
  viewerId: string,
  fullAudience: SQL,
): SQL {
  return sql`SELECT e.message_id AS messageId, ${EMERGENCY_DELETION_MARK} AS kind
    FROM messages m
    JOIN emergency_deletion_requests e INDEXED BY ${sql.identifier(PENDING_EMERGENCY_DELETION_INDEX)}
      ON e.message_id = m.id
    JOIN channels c ON c.room_id = m.room_id
    WHERE m.room_id = ${roomId} AND ${roomViewableBy(sql`m.room_id`, viewerId)}
      AND c.purpose = 'announcement' AND m.deleted_at IS NULL AND e.status = 'pending'
      AND (${fullAudience} OR e.requested_by = ${viewerId})`;
}

const request = alias(emergencyDeletionRequests, "e");
const requester = alias(users, "requester");
const decider = alias(users, "decider");
const rowSchema = z.object({
  id: z.custom<Ulid>(isUlid),
  status: z.enum(EMERGENCY_DELETION_STATUSES),
  reason: z.string(),
  rejectReason: z.string().nullable(),
  requesterId: z.string(),
  requesterName: z.string(),
  messageId: z.string(),
  channelId: z.string(),
  channelName: z.string(),
  parentMessageId: z.string().nullable(),
  authorId: z.string(),
  authorName: z.string(),
  body: z.string().nullable(),
  deleted: z.literal([0, 1]).transform((value) => value === 1),
  messageCreatedAt: z.string(),
  deciderId: z.string().nullable(),
  deciderName: z.string().nullable(),
  decidedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  createdAt: z.string(),
});

export type EmergencyDeletionListQuery = {
  status: EmergencyDeletionStatus;
  limit: number;
  messageId?: string | undefined;
  cursor?: CursorPayload | undefined;
  scope?: EmergencyDeletionScope | undefined;
};

export async function listEmergencyDeletions(
  db: Database,
  viewerId: string,
  { status, messageId, cursor, limit, scope }: EmergencyDeletionListQuery,
) {
  const byMessage =
    messageId === undefined
      ? sql``
      : sql`AND ${request.messageId} = ${messageId}`;
  const boundary =
    cursor === undefined
      ? sql``
      : sql`AND ${afterCursor({ sort: request.createdAt, id: request.id }, cursor, "desc")}`;
  const admin = globalAdminSql(viewerId);
  const own = sql`${request.requestedBy} = ${viewerId}`;
  const audience =
    scope === "review"
      ? admin
      : scope === "mine"
        ? own
        : sql`(${admin} OR ${own})`;
  const readRows = db
    .select({
      id: sql`${request.id}`.as("request_id"),
      status: request.status,
      reason: request.reason,
      rejectReason: request.rejectReason,
      requesterId: sql`${requester.id}`.as("requester_id"),
      requesterName: sql`${requester.displayName}`.as("requester_name"),
      messageId: sql`${messages.id}`.as("message_id"),
      channelId: channels.roomId,
      channelName: channels.name,
      parentMessageId: messages.parentMessageId,
      authorId: messages.senderId,
      authorName: messages.senderDisplayName,
      messageCreatedAt: sql`${messages.createdAt}`.as("message_created_at"),
      body: sql`CASE WHEN ${messages.deletedAt} IS NULL THEN ${messages.body} END`,
      deleted: sql`${messages.deletedAt} IS NOT NULL`,
      deciderId: sql`${decider.id}`.as("decider_id"),
      deciderName: sql`${decider.displayName}`.as("decider_name"),
      decidedAt: request.decidedAt,
      closedAt: request.closedAt,
      createdAt: request.createdAt,
    })
    .from(request)
    .innerJoin(messages, eq(messages.id, request.messageId))
    .innerJoin(channels, eq(channels.roomId, messages.roomId))
    .innerJoin(requester, eq(requester.id, request.requestedBy))
    .leftJoin(decider, eq(decider.id, request.decidedBy))
    .where(
      sql`${request.status} = ${status} ${byMessage} ${boundary}
      AND ${roomViewableBy(sql`${messages.roomId}`, viewerId)} AND ${audience}`,
    )
    .orderBy(sql`${request.createdAt} DESC`, sql`${request.id} DESC`)
    .limit(limit + 1);
  const [qualification, rows] =
    scope === "review"
      ? await db.batch([
          db.select({ allowed: admin }).from(sql`(SELECT 1)`),
          readRows,
        ])
      : [undefined, await readRows];
  const reviewAllowed =
    qualification === undefined ||
    z.object({ allowed: z.literal([0, 1]) }).parse(qualification[0]).allowed ===
      1;
  const page = toPage(
    z.array(rowSchema).parse(rows),
    limit,
    ({ createdAt, id }) => ({ v: createdAt, id }),
  );
  return {
    reviewAllowed,
    nextCursor: page.nextCursor,
    items: page.items.map((row) => ({
      id: row.id,
      status: row.status,
      reason: row.reason,
      rejectReason: row.rejectReason,
      requestedBy: { id: row.requesterId, displayName: row.requesterName },
      message: {
        id: row.messageId,
        channelId: row.channelId,
        channelName: row.channelName,
        parentMessageId: row.parentMessageId,
        author: { id: row.authorId, displayName: row.authorName },
        body: row.body === null ? null : fromStoredBody(row.body),
        deleted: row.deleted,
        createdAt: row.messageCreatedAt,
      },
      decidedBy:
        row.deciderId === null || row.deciderName === null
          ? null
          : { id: row.deciderId, displayName: row.deciderName },
      decidedAt: row.decidedAt,
      closedAt: row.closedAt,
      createdAt: row.createdAt,
    })),
  };
}
