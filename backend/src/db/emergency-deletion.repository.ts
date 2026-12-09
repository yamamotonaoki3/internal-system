import { eq, sql } from "drizzle-orm";
import { emergencyDeletionRequests, messages } from "../../db/schema";
import { auditLogInsert } from "./audit-log.repository";
import type { Database } from "./database";
import {
  assertEmergencyDeletionExists,
  emergencyDeletionCancellable,
  emergencyDeletionCreatable,
  listEmergencyDeletions,
  type EmergencyDeletionListQuery,
} from "./emergency-deletion.sql";
import { findGlobalAdminIds } from "./global-admin-recipients.sql";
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

export function createEmergencyDeletionRepository(db: Database) {
  function audit(input: WriteInput, operation: "create" | "cancel") {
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
        })
        .from(emergencyDeletionRequests)
        .innerJoin(
          messages,
          eq(messages.id, emergencyDeletionRequests.messageId),
        )
        .where(eq(emergencyDeletionRequests.id, id))
        .limit(1);
      return rows[0] ?? null;
    },
  };
}

export type EmergencyDeletionRepository = ReturnType<
  typeof createEmergencyDeletionRepository
>;
