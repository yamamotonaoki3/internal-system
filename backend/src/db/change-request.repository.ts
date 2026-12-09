import { sql } from "drizzle-orm";
import { messageChangeRequests, notifications } from "../../db/schema";
import type { ChangeRequestKind } from "../../../shared/announcement-rules";
import type { NotificationKind } from "../../../shared/notification-kinds";
import type { AuditAction } from "../lib/audit-actions";
import { newUlid } from "../lib/ulid";
import { auditLogInsert } from "./audit-log.repository";
import {
  changeRequestCreatable,
  listRoomChangeRequestMarks,
  readChangeRequestsForViewer,
} from "./change-request.sql";
import type { Database } from "./database";

export class ChangeRequestPreconditionError extends Error {
  constructor(cause: unknown) {
    super("依頼を作成する前提が変わりました", { cause });
  }
}

export class ChangeRequestDuplicateError extends Error {
  constructor(cause: unknown) {
    super("同じ種類の未処理の依頼があります", { cause });
  }
}

const notificationKinds = {
  edit: "message_change.edit_requested",
  delete: "message_change.delete_requested",
} as const satisfies Record<ChangeRequestKind, NotificationKind>;
const auditActions = {
  edit: "message_change_request.edit_requested",
  delete: "message_change_request.delete_requested",
} as const satisfies Record<ChangeRequestKind, AuditAction>;

function translateError(error: unknown): never {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (
      /^(?:D1_ERROR: )?NOT NULL constraint failed: message_change_requests\.message_id(?:$|:)/i.test(
        current.message,
      )
    )
      throw new ChangeRequestPreconditionError(error);
    if (
      /^(?:D1_ERROR: )?UNIQUE constraint failed: message_change_requests\.message_id, message_change_requests\.kind(?:$|:)/i.test(
        current.message,
      )
    )
      throw new ChangeRequestDuplicateError(error);
    current = current.cause;
  }
  throw error;
}

type CreateInput = {
  id: string;
  messageId: string;
  roomId: string;
  userId: string;
  kind: ChangeRequestKind;
  reason: string | null;
  createdAt: string;
  traceId: string;
};

export function createChangeRequestRepository(db: Database) {
  return {
    async create(input: CreateInput): Promise<void> {
      try {
        await db.batch([
          db.insert(messageChangeRequests).values({
            id: input.id,
            messageId: sql`CASE WHEN ${changeRequestCreatable(input)} THEN ${input.messageId} ELSE NULL END`,
            requestedBy: input.userId,
            kind: input.kind,
            reason: input.reason,
            status: "pending",
            createdAt: input.createdAt,
          }),
          db.insert(notifications).select(sql`
            SELECT ${newUlid()}, m.sender_id, ${notificationKinds[input.kind]}, m.room_id,
              m.id, COALESCE(m.parent_message_id, m.id), ${input.createdAt}, NULL
            FROM messages m WHERE m.id = ${input.messageId}`),
          auditLogInsert(db, {
            actorId: input.userId,
            action: auditActions[input.kind],
            targetType: "message",
            targetId: input.messageId,
            result: "success",
            traceId: input.traceId,
            detail: { roomId: input.roomId, requestId: input.id },
          }),
        ]);
      } catch (error) {
        translateError(error);
      }
    },
    listForViewer: (input: Parameters<typeof readChangeRequestsForViewer>[1]) =>
      readChangeRequestsForViewer(db, input),
    listRoomMarks: (input: Parameters<typeof listRoomChangeRequestMarks>[1]) =>
      listRoomChangeRequestMarks(db, input),
  };
}

export type ChangeRequestRepository = ReturnType<
  typeof createChangeRequestRepository
>;
