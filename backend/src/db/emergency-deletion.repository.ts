import { eq, sql } from "drizzle-orm";
import {
  channels,
  departments,
  emergencyDeletionRequests,
  messages,
} from "../../db/schema";
import { auditLogInsert } from "./audit-log.repository";
import {
  resolvePendingChangeRequests,
  resolvedRequestIdsDetail,
} from "./change-request.sql";
import type { Database } from "./database";
import {
  assertEmergencyDeletionExists,
  emergencyDeletionApprovable,
  emergencyDeletionCancellable,
  emergencyDeletionCreatable,
  emergencyDeletionRejectable,
  listEmergencyDeletions,
  type EmergencyDeletionListQuery,
} from "./emergency-deletion.sql";
import { findGlobalAdminIds } from "./global-admin-recipients.sql";
import {
  markMessageAttachmentsDeleted,
  removeDeletedMessageIndexes,
} from "./message-modify.sql";
import { notificationInserts } from "./notification.repository";

export class EmergencyDeletionDuplicateError extends Error {
  constructor(cause: unknown) {
    super("この投稿への緊急削除がすでに申請されています", { cause });
    this.name = "EmergencyDeletionDuplicateError";
  }
}

export class EmergencyDeletionPreconditionError extends Error {
  constructor(cause: unknown) {
    super("緊急削除の申請の前提が変わりました", { cause });
    this.name = "EmergencyDeletionPreconditionError";
  }
}

function translateError(error: unknown): unknown {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (
      /(?:^|: )UNIQUE constraint failed: emergency_deletion_requests\.message_id(?:$|:)/i.test(
        current.message,
      )
    )
      return new EmergencyDeletionDuplicateError(error);
    if (
      /(?:^|: )NOT NULL constraint failed: emergency_deletion_requests\.(?:message_id|status)(?:$|:)/i.test(
        current.message,
      )
    )
      return new EmergencyDeletionPreconditionError(error);
    current = current.cause;
  }
  return error;
}

async function writeBatch(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    throw translateError(error);
  }
}

type WriteInput = {
  id: string;
  messageId: string;
  roomId: string;
  userId: string;
  recipientIds: readonly string[];
  traceId: string;
  now: string;
};

type DecisionInput = Omit<WriteInput, "recipientIds"> & { requestedBy: string };

export function createEmergencyDeletionRepository(db: Database) {
  function audit(
    input: Omit<WriteInput, "recipientIds">,
    operation: "create" | "cancel" | "reject",
  ) {
    return auditLogInsert(db, {
      actorId: input.userId,
      action: `emergency_deletion_request.${operation}`,
      targetType: "message",
      targetId: input.messageId,
      traceId: input.traceId,
      result: "success",
      detail: { roomId: input.roomId, requestId: input.id },
    });
  }

  return {
    async create(input: WriteInput & { reason: string }) {
      await writeBatch(() =>
        db.batch([
          // 前提が崩れた場合は NOT NULL 違反で、通知と監査を含む batch を取り消す。
          db.insert(emergencyDeletionRequests).values({
            id: input.id,
            messageId: sql`CASE WHEN ${emergencyDeletionCreatable(input)} THEN ${input.messageId} ELSE NULL END`,
            requestedBy: input.userId,
            reason: input.reason,
            status: "pending",
            createdAt: input.now,
          }),
          ...notificationInserts(db, input.recipientIds, {
            kind: "emergency_deletion.submitted",
          }),
          audit(input, "create"),
        ]),
      );
    },
    async cancel(input: WriteInput) {
      await writeBatch(() =>
        db.batch([
          assertEmergencyDeletionExists(db, input),
          db
            .update(emergencyDeletionRequests)
            .set({
              status: sql`CASE WHEN ${emergencyDeletionCancellable(input)} THEN 'cancelled' ELSE NULL END`,
              closedAt: input.now,
            })
            .where(eq(emergencyDeletionRequests.id, input.id)),
          ...notificationInserts(db, input.recipientIds, {
            kind: "emergency_deletion.cancelled",
          }),
          audit(input, "cancel"),
        ]),
      );
    },
    async approve(input: DecisionInput) {
      await writeBatch(async () => {
        const onlyWhen = sql`1 = 1`;
        const beforeDelete = [
          assertEmergencyDeletionExists(db, input),
          db
            .update(emergencyDeletionRequests)
            .set({
              status: sql`CASE WHEN ${emergencyDeletionApprovable(input)} THEN 'approved' ELSE NULL END`,
              decidedBy: input.userId,
              decidedAt: input.now,
            })
            .where(eq(emergencyDeletionRequests.id, input.id)),
          auditLogInsert(
            db,
            {
              actorId: input.userId,
              action: "emergency_deletion_request.approve",
              targetType: "message",
              targetId: input.messageId,
              traceId: input.traceId,
              result: "success",
              detail: { roomId: input.roomId, requestId: input.id },
            },
            {
              detailSql: resolvedRequestIdsDetail(input.messageId, {
                roomId: input.roomId,
                requestId: input.id,
              }),
            },
          ),
          markMessageAttachmentsDeleted(
            db,
            { ...input, deletedAt: input.now },
            onlyWhen,
          ),
          resolvePendingChangeRequests(db, {
            messageId: input.messageId,
            resolvedAt: input.now,
            onlyWhen,
          }),
        ] as const;
        const results = await db.batch([
          ...beforeDelete,
          db
            .update(messages)
            .set({ deletedAt: input.now, deletedBy: input.userId })
            .where(eq(messages.id, input.messageId)),
          ...notificationInserts(db, [input.requestedBy], {
            kind: "emergency_deletion.approved",
          }),
          ...removeDeletedMessageIndexes(db, input.messageId),
        ]);
        if (results[beforeDelete.length]?.meta.changes !== 1)
          throw new Error("緊急削除の対象を削除できませんでした");
      });
    },
    async reject(input: DecisionInput & { reason: string | null }) {
      await writeBatch(() =>
        db.batch([
          assertEmergencyDeletionExists(db, input),
          db
            .update(emergencyDeletionRequests)
            .set({
              status: sql`CASE WHEN ${emergencyDeletionRejectable(input.userId)} THEN 'rejected' ELSE NULL END`,
              rejectReason: input.reason,
              decidedBy: input.userId,
              decidedAt: input.now,
            })
            .where(eq(emergencyDeletionRequests.id, input.id)),
          ...notificationInserts(db, [input.requestedBy], {
            kind: "emergency_deletion.rejected",
          }),
          audit(input, "reject"),
        ]),
      );
    },
    findGlobalAdminIds: () => findGlobalAdminIds(db),
    list: (viewerId: string, query: EmergencyDeletionListQuery) =>
      listEmergencyDeletions(db, viewerId, query),
    async findForDecision(id: string) {
      const rows = await db
        .select({
          id: emergencyDeletionRequests.id,
          status: emergencyDeletionRequests.status,
          requestedBy: emergencyDeletionRequests.requestedBy,
          messageId: emergencyDeletionRequests.messageId,
          roomId: messages.roomId,
          messageDeletedAt: messages.deletedAt,
          channelPurpose: channels.purpose,
          channelArchivedAt: channels.deletedAt,
          departmentIsActive: departments.isActive,
        })
        .from(emergencyDeletionRequests)
        .innerJoin(
          messages,
          eq(messages.id, emergencyDeletionRequests.messageId),
        )
        .leftJoin(channels, eq(channels.roomId, messages.roomId))
        .leftJoin(departments, eq(departments.id, channels.departmentId))
        .where(eq(emergencyDeletionRequests.id, id))
        .limit(1);
      return rows[0] ?? null;
    },
  };
}

export type EmergencyDeletionRepository = ReturnType<
  typeof createEmergencyDeletionRepository
>;
