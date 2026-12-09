import { withDatabase } from "../db/database";
import {
  createEmergencyDeletionRepository,
  EmergencyDeletionDuplicateError,
  EmergencyDeletionPreconditionError,
  type EmergencyDeletionRepository,
} from "../db/emergency-deletion.repository";
import type { EmergencyDeletionListQuery } from "../db/emergency-deletion.sql";
import {
  createMessageRepository,
  type MessageRepository,
} from "../db/message.repository";
import { createRoleAssignmentRepository } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { createLogger } from "../lib/logger/logger";
import { newUlid } from "../lib/ulid";
import { createAppAuthorizer } from "./authorizer";
import { createMessageService, type MessageActor } from "./message.service";

const permission = "perm.announcement.edit_delete";

function deny(
  actor: MessageActor,
  operation: "create" | "cancel",
  messageId: string,
  reason: "not_author" | "admin_can_delete" | "not_requester",
  message: string,
): never {
  createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
    `emergency_deletion_request.${operation}`,
    messageId,
    "failure",
    { reason },
  );
  throw new AppError("FORBIDDEN", message);
}

function stateChanged(error: EmergencyDeletionPreconditionError) {
  return new AppError(
    "CONFLICT",
    "状態が変わりました。読み込み直してください",
    {},
    { cause: error },
  );
}

export function createEmergencyDeletionService(
  repository: EmergencyDeletionRepository,
  messages: Pick<MessageRepository, "findForModification">,
  rooms: Pick<ReturnType<typeof createMessageService>, "requireRoomVisible">,
  {
    authorizer,
    now = () => new Date(),
  }: {
    authorizer: Pick<
      ReturnType<typeof createAppAuthorizer>,
      "can" | "authorize"
    >;
    now?: () => Date;
  },
) {
  async function requireCreatable(actor: MessageActor, messageId: string) {
    const message = await messages.findForModification(messageId);
    if (message === null)
      throw new AppError("NOT_FOUND", "チャンネルが見つかりません");
    const room = await rooms.requireRoomVisible(message.roomId, actor);
    if (
      room.kind !== "channel" ||
      room.channel.purpose !== "announcement" ||
      room.channel.departmentId === null
    )
      throw new AppError(
        "VALIDATION_ERROR",
        "お知らせ専用チャンネルの投稿に申請できます",
        { fields: [] },
      );
    if (message.senderId === actor.userId)
      deny(
        actor,
        "create",
        messageId,
        "not_author",
        "自分の投稿には申請できません",
      );
    if (await authorizer.can(actor, permission, { type: "company" }))
      deny(
        actor,
        "create",
        messageId,
        "admin_can_delete",
        "全体管理者は直接削除できます",
      );
    await authorizer.authorize(actor, permission, {
      type: "department",
      departmentId: room.channel.departmentId,
    });
    if (message.deletedAt !== null)
      throw new AppError("CONFLICT", "このメッセージはすでに削除されています");
    if (!room.channel.departmentIsActive)
      throw new AppError(
        "CONFLICT",
        "部署が無効のため、このチャンネルは読み取り専用です",
      );
    return message;
  }

  async function requireCancellable(actor: MessageActor, requestId: string) {
    const request = await repository.findForDecision(requestId);
    if (request === null)
      throw new AppError("NOT_FOUND", "申請が見つかりません");
    if (request.requestedBy !== actor.userId)
      deny(
        actor,
        "cancel",
        request.messageId,
        "not_requester",
        "自分の申請だけ取り消せます",
      );
    if (request.status !== "pending")
      throw new AppError("CONFLICT", "この申請はすでに処理されています");
    return request;
  }

  async function recipients(actor: MessageActor) {
    return (await repository.findGlobalAdminIds()).filter(
      (id) => id !== actor.userId,
    );
  }

  return {
    async create(actor: MessageActor, messageId: string, reason: string) {
      const { roomId } = await requireCreatable(actor, messageId);
      const id = newUlid();
      const createdAt = now().toISOString();
      const recipientIds = await recipients(actor);
      try {
        await repository.create({
          ...actor,
          id,
          messageId,
          roomId,
          reason,
          recipientIds,
          now: createdAt,
        });
      } catch (error) {
        if (error instanceof EmergencyDeletionDuplicateError)
          throw new AppError(
            "CONFLICT",
            "すでに申請中です",
            {},
            { cause: error },
          );
        if (!(error instanceof EmergencyDeletionPreconditionError)) throw error;
        await requireCreatable(actor, messageId);
        throw stateChanged(error);
      }
      return { id, messageId, status: "pending" as const, createdAt };
    },
    list(actor: MessageActor, query: EmergencyDeletionListQuery) {
      return repository.list(actor.userId, query);
    },
    async cancel(actor: MessageActor, requestId: string) {
      const { id, messageId, roomId } = await requireCancellable(
        actor,
        requestId,
      );
      const recipientIds = await recipients(actor);
      try {
        await repository.cancel({
          ...actor,
          id,
          messageId,
          roomId,
          recipientIds,
          now: now().toISOString(),
        });
      } catch (error) {
        if (!(error instanceof EmergencyDeletionPreconditionError)) throw error;
        await requireCancellable(actor, requestId);
        throw stateChanged(error);
      }
      return { id, status: "cancelled" as const };
    },
  };
}

export function withEmergencyDeletionService<T>(
  env: Env,
  actor: MessageActor,
  run: (
    service: ReturnType<typeof createEmergencyDeletionService>,
  ) => Promise<T>,
) {
  return withDatabase(env, (db) => {
    const messages = createMessageRepository(db);
    const authorizer = createAppAuthorizer(createRoleAssignmentRepository(db), {
      logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
    });
    return run(
      createEmergencyDeletionService(
        createEmergencyDeletionRepository(db),
        messages,
        createMessageService(messages, { authorizer }),
        { authorizer },
      ),
    );
  });
}
