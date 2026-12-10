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
import {
  createRoleAssignmentRepository,
  withRoleAssignments,
} from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { createLogger } from "../lib/logger/logger";
import { newUlid } from "../lib/ulid";
import { createAppAuthorizer } from "./authorizer";
import { purgeAttachmentsOfMessage } from "./attachment-purge";
import { assertRecentReauth } from "./credentials.service";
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
    purgeAttachmentsOf,
  }: {
    authorizer: Pick<
      ReturnType<typeof createAppAuthorizer>,
      "can" | "authorize"
    >;
    now?: () => Date;
    purgeAttachmentsOf?: (messageId: string) => Promise<void>;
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

  async function requireDecision(
    actor: MessageActor,
    requestId: string,
    decision: "approve" | "reject",
  ) {
    await authorizer.authorize(actor, permission, { type: "company" });
    const request = await repository.findForDecision(requestId);
    if (request === null)
      throw new AppError("NOT_FOUND", "申請が見つかりません");
    if (request.status !== "pending")
      throw new AppError("CONFLICT", "この申請はすでに処理されています");
    if (decision === "approve") {
      if (request.messageDeletedAt !== null)
        throw new AppError(
          "CONFLICT",
          "投稿がすでに削除されているため承認できません",
        );
      if (
        request.channelPurpose !== "announcement" ||
        request.channelArchivedAt !== null ||
        request.departmentIsActive !== true
      )
        throw new AppError("CONFLICT", "このチャンネルの投稿は承認できません");
    }
    return request;
  }

  async function decide(
    actor: MessageActor,
    requestId: string,
    operation: "approve" | "reject",
    reason: string | null,
  ) {
    const { id, messageId, roomId, requestedBy } = await requireDecision(
      actor,
      requestId,
      operation,
    );
    const decidedAt = now();
    assertRecentReauth(actor.reauthenticatedAt ?? null, decidedAt);
    const input = {
      ...actor,
      id,
      messageId,
      roomId,
      requestedBy,
      now: decidedAt.toISOString(),
    };
    try {
      if (operation === "approve") await repository.approve(input);
      else await repository.reject({ ...input, reason });
    } catch (error) {
      if (!(error instanceof EmergencyDeletionPreconditionError)) throw error;
      await requireDecision(actor, requestId, operation);
      throw stateChanged(error);
    }
    if (operation === "approve" && purgeAttachmentsOf !== undefined) {
      try {
        await purgeAttachmentsOf(messageId);
      } catch (error) {
        createLogger({ traceId: actor.traceId, userId: actor.userId }).error(
          "メッセージの添付の後始末に失敗した",
          { error },
        );
      }
    }
    return {
      id,
      status:
        operation === "approve" ? ("approved" as const) : ("rejected" as const),
      decidedBy: actor.userId,
      decidedAt: input.now,
    };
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
    async list(actor: MessageActor, query: EmergencyDeletionListQuery) {
      const { reviewAllowed, ...page } = await repository.list(
        actor.userId,
        query,
      );
      if (!reviewAllowed) {
        createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
          "emergency_deletion_request.review",
          "company",
          "failure",
          { reason: "not_global_admin" },
        );
        throw new AppError(
          "FORBIDDEN",
          "緊急削除の申請を決裁する権限がありません",
        );
      }
      return query.scope === undefined ? page : { ...page, scope: query.scope };
    },
    approve: (actor: MessageActor, requestId: string) =>
      decide(actor, requestId, "approve", null),
    reject: (actor: MessageActor, requestId: string, reason: string | null) =>
      decide(actor, requestId, "reject", reason),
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
    const logger = createLogger({
      traceId: actor.traceId,
      userId: actor.userId,
    });
    const authorizer = createAppAuthorizer(createRoleAssignmentRepository(db), {
      logger,
    });
    return run(
      createEmergencyDeletionService(
        createEmergencyDeletionRepository(db),
        messages,
        createMessageService(messages, { authorizer }),
        {
          authorizer,
          purgeAttachmentsOf: (messageId) =>
            purgeAttachmentsOfMessage(env, messageId, logger),
        },
      ),
    );
  });
}

export function canDecideEmergencyDeletions(
  env: Env,
  userId: string,
  traceId: string,
) {
  return withRoleAssignments(env, (repository) =>
    createAppAuthorizer(repository, { logger: createLogger({ traceId }) }).can(
      { userId },
      permission,
      { type: "company" },
    ),
  );
}
