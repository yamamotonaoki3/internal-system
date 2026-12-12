import {
  ChangeRequestDuplicateError,
  ChangeRequestPreconditionError,
  createChangeRequestRepository,
  type ChangeRequestRepository,
} from "../db/change-request.repository";
import { withDatabase } from "../db/database";
import {
  createMessageRepository,
  type MessageRepository,
} from "../db/message.repository";
import { createRoleAssignmentRepository } from "../db/role-assignment.repository";
import type { ChangeRequestKind } from "../../../shared/announcement-rules";
import { AppError } from "../lib/app-error";
import type { CursorPayload } from "../lib/cursor";
import { createLogger } from "../lib/logger/logger";
import { newUlid } from "../lib/ulid";
import { createAppAuthorizer } from "./authorizer";
import { createMessageService, type MessageActor } from "./message.service";

type RoomReader = Pick<
  ReturnType<typeof createMessageService>,
  "requireRoomVisible" | "requireRoomReadable"
>;
type Authorizer = Pick<
  ReturnType<typeof createAppAuthorizer>,
  "can" | "authorize"
>;
const permission = "perm.announcement.edit_delete";

function deny(
  actor: MessageActor,
  operation: "create" | "view",
  messageId: string,
  reason: string,
  text: string,
): never {
  createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
    `message_change_request.${operation}`,
    messageId,
    "failure",
    { reason },
  );
  throw new AppError("FORBIDDEN", text);
}

export function createChangeRequestService(
  repository: ChangeRequestRepository,
  messages: Pick<MessageRepository, "findForModification">,
  rooms: RoomReader,
  {
    authorizer,
    now = () => new Date(),
  }: { authorizer: Authorizer; now?: () => Date },
) {
  async function loadVisibleTarget(actor: MessageActor, messageId: string) {
    const message = await messages.findForModification(messageId);
    if (message === null)
      throw new AppError("NOT_FOUND", "チャンネルが見つかりません");
    const room = await rooms.requireRoomVisible(message.roomId, actor);
    return { message, room };
  }

  async function requireCreatable(
    actor: MessageActor,
    messageId: string,
    kind: ChangeRequestKind,
  ) {
    const { message, room } = await loadVisibleTarget(actor, messageId);
    if (
      room.kind !== "channel" ||
      room.channel.purpose !== "announcement" ||
      room.channel.departmentId === null
    )
      throw new AppError(
        "VALIDATION_ERROR",
        "お知らせ専用チャンネルの投稿に依頼できます",
        { fields: [] },
      );
    if (message.senderId === actor.userId)
      deny(
        actor,
        "create",
        messageId,
        "not_author",
        "自分の投稿には依頼できません",
      );
    if (await authorizer.can(actor, permission, { type: "company" })) {
      if (kind === "delete")
        deny(
          actor,
          "create",
          messageId,
          "admin_can_delete",
          "削除は直接できます",
        );
    } else {
      await authorizer.authorize(actor, permission, {
        type: "department",
        departmentId: room.channel.departmentId,
      });
    }
    if (message.deletedAt !== null)
      throw new AppError("CONFLICT", "このメッセージはすでに削除されています");
    if (!room.channel.departmentIsActive)
      throw new AppError(
        "CONFLICT",
        "部署が無効のため、このチャンネルは読み取り専用です",
      );
    return message;
  }

  return {
    async create(
      actor: MessageActor,
      messageId: string,
      input: { kind: ChangeRequestKind; reason?: string | null | undefined },
    ) {
      const { kind, reason } = input;
      const { roomId } = await requireCreatable(actor, messageId, kind);
      const id = newUlid();
      const createdAt = now().toISOString();
      try {
        await repository.create({
          id,
          messageId,
          roomId,
          userId: actor.userId,
          traceId: actor.traceId,
          kind,
          reason: reason ?? null,
          createdAt,
        });
      } catch (error) {
        if (error instanceof ChangeRequestDuplicateError)
          throw new AppError(
            "CONFLICT",
            "すでに依頼されています",
            {},
            { cause: error },
          );
        if (!(error instanceof ChangeRequestPreconditionError)) throw error;
        await requireCreatable(actor, messageId, kind);
        throw new AppError(
          "CONFLICT",
          "状態が変わりました。読み込み直してください",
          {},
          { cause: error },
        );
      }
      return { id, messageId, kind, status: "pending" as const, createdAt };
    },
    async list(actor: MessageActor, messageId: string) {
      await loadVisibleTarget(actor, messageId);
      const { audience, items } = await repository.listForViewer({
        messageId,
        viewerId: actor.userId,
      });
      if (!audience?.visible)
        throw new AppError("NOT_FOUND", "チャンネルが見つかりません");
      if (!audience.announcement || !(audience.full || audience.own))
        deny(
          actor,
          "view",
          messageId,
          "not_request_audience",
          "依頼の内容を見る権限がありません",
        );
      return { items };
    },
    async roomMarks(
      actor: MessageActor,
      roomId: string,
      query: { limit: number; cursor?: CursorPayload | undefined },
    ) {
      await rooms.requireRoomReadable(roomId, actor);
      return repository.listRoomMarks({
        ...query,
        roomId,
        viewerId: actor.userId,
      });
    },
  };
}

export function withChangeRequestService<T>(
  env: Env,
  actor: MessageActor,
  run: (service: ReturnType<typeof createChangeRequestService>) => Promise<T>,
) {
  return withDatabase(env, (db) => {
    const messages = createMessageRepository(db);
    const authorizer = createAppAuthorizer(createRoleAssignmentRepository(db), {
      logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
    });
    return run(
      createChangeRequestService(
        createChangeRequestRepository(db),
        messages,
        createMessageService(messages, { authorizer }),
        { authorizer },
      ),
    );
  });
}
