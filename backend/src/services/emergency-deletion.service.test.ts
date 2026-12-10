import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHANGE_REQUEST_TEST_BODY,
  cleanupAnnouncementChangeRequests,
  EMERGENCY_DELETION_TEST_REASON,
  seedAnnouncementChangeRequests,
} from "../../test/announcement-moderation-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  archiveChannel,
  deactivateDepartment,
  markDeleted,
  modifyTraceId,
} from "../../test/message-modify-fixtures";
import { withDatabase } from "../db/database";
import {
  createEmergencyDeletionRepository,
  EmergencyDeletionPreconditionError,
  type EmergencyDeletionRepository,
} from "../db/emergency-deletion.repository";
import { createMessageRepository } from "../db/message.repository";
import { createRoleAssignmentRepository } from "../db/role-assignment.repository";
import { createLogger } from "../lib/logger/logger";
import { newUlid } from "../lib/ulid";
import { createAppAuthorizer } from "./authorizer";
import { createEmergencyDeletionService } from "./emergency-deletion.service";
import { createMessageService } from "./message.service";

let world: Awaited<ReturnType<typeof seedAnnouncementChangeRequests>>;
let postId: string;

beforeEach(async () => {
  world = await seedAnnouncementChangeRequests();
  postId = await insertMessage({
    roomId: world.department.announcementChannelId,
    senderId: world.author.userId,
    body: CHANGE_REQUEST_TEST_BODY,
  });
});
afterEach(cleanupAnnouncementChangeRequests);

function withService(
  replace: (
    repository: EmergencyDeletionRepository,
  ) => Partial<EmergencyDeletionRepository>,
  run: (
    service: ReturnType<typeof createEmergencyDeletionService>,
  ) => Promise<unknown>,
) {
  return withDatabase(env, (db) => {
    const repository = createEmergencyDeletionRepository(db);
    const messages = createMessageRepository(db);
    const authorizer = createAppAuthorizer(createRoleAssignmentRepository(db), {
      logger: createLogger({ traceId: modifyTraceId() }),
    });
    return run(
      createEmergencyDeletionService(
        { ...repository, ...replace(repository) },
        messages,
        createMessageService(messages, { authorizer }),
        { authorizer },
      ),
    );
  });
}

const actor = () => ({ userId: world.owner.userId, traceId: modifyTraceId() });
const create = (service: ReturnType<typeof createEmergencyDeletionService>) =>
  service.create(actor(), postId, EMERGENCY_DELETION_TEST_REASON);

describe("#482 緊急削除の申請の前提の読み直し", () => {
  it.each([
    [
      "投稿の削除",
      () => markDeleted(postId, world.author.userId),
      "CONFLICT",
      "このメッセージはすでに削除されています",
    ],
    [
      "部署の無効化",
      () => deactivateDepartment(world.department.id),
      "CONFLICT",
      "部署が無効のため、このチャンネルは読み取り専用です",
    ],
    [
      "部屋のアーカイブ",
      () => archiveChannel(world.department.announcementChannelId),
      "NOT_FOUND",
      "チャンネルが見つかりません",
    ],
  ] as const)(
    "#482 7-2 AC-7: 作成直前に%sが確定した場合のエラーを返す",
    async (_label, change, code, userMessage) => {
      await expect(
        withService(
          (repository) => ({
            async create(input) {
              await change();
              await repository.create(input);
            },
          }),
          create,
        ),
      ).rejects.toMatchObject({ code, userMessage });
    },
  );

  it.each(["create", "cancel"] as const)(
    "#482 7-2 AC-7: %s の確定直前に通知先が変わった場合は確かめ直しを求める",
    async (operation) => {
      const requestId = newUlid();
      const cause = new EmergencyDeletionPreconditionError(
        new Error("[UNIT_TEST_482] 前提の変更"),
      );
      const run =
        operation === "create"
          ? create
          : (service: ReturnType<typeof createEmergencyDeletionService>) =>
              service.cancel(actor(), requestId);
      await expect(
        withService(
          () => ({
            [operation]: () => Promise.reject(cause),
            findForDecision: () =>
              Promise.resolve({
                id: requestId,
                status: "pending",
                requestedBy: world.owner.userId,
                messageId: postId,
                roomId: world.department.announcementChannelId,
                messageDeletedAt: null,
                channelPurpose: "announcement",
                channelArchivedAt: null,
                departmentIsActive: true,
              }),
          }),
          run,
        ),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        userMessage: "状態が変わりました。読み込み直してください",
        cause,
      });
    },
  );

  it("#482 7-2 AC-7: 取消の間に無効になったら、読み直して処理済みを伝える", async () => {
    const requestId = newUlid();
    let invalidated = false;
    await expect(
      withService(
        () => ({
          findForDecision: () =>
            Promise.resolve({
              id: requestId,
              status: invalidated ? "void" : "pending",
              requestedBy: world.owner.userId,
              messageId: postId,
              roomId: world.department.announcementChannelId,
              messageDeletedAt: null,
              channelPurpose: "announcement",
              channelArchivedAt: null,
              departmentIsActive: true,
            }),
          cancel() {
            invalidated = true;
            return Promise.reject(
              new EmergencyDeletionPreconditionError(
                new Error("[UNIT_TEST_482] 無効の確定"),
              ),
            );
          },
        }),
        (service) => service.cancel(actor(), requestId),
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      userMessage: "この申請はすでに処理されています",
    });
  });

  it.each(["create", "cancel"] as const)(
    "#482 7-2 AC-7: %s で起きた未知のエラーを伝える",
    async (operation) => {
      const requestId = newUlid();
      const cause = new Error("[UNIT_TEST_482] 予期しないエラー");
      const run =
        operation === "create"
          ? create
          : (service: ReturnType<typeof createEmergencyDeletionService>) =>
              service.cancel(actor(), requestId);
      await expect(
        withService(
          () => ({
            [operation]: () => Promise.reject(cause),
            findForDecision: () =>
              Promise.resolve({
                id: requestId,
                status: "pending",
                requestedBy: world.owner.userId,
                messageId: postId,
                roomId: world.department.announcementChannelId,
                messageDeletedAt: null,
                channelPurpose: "announcement",
                channelArchivedAt: null,
                departmentIsActive: true,
              }),
          }),
          run,
        ),
      ).rejects.toBe(cause);
    },
  );
});
