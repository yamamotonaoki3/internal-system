import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  attachmentDeletion,
  cleanupAnnouncementModeration,
  deletionRecords,
  directDeleteEffects,
  MODERATION_TEST_REASON,
  seedAnnouncementModeration,
  seedModeratedAttachment,
  seedModeratedMessage,
} from "../../test/announcement-moderation-fixtures";
import { deactivateUser } from "../../test/dm-fixtures";
import {
  deactivateDepartment,
  markDeleted,
  messageRow,
} from "../../test/message-modify-fixtures";
import { withDatabase } from "../db/database";
import { withChannels } from "../db/channel.repository";
import {
  createMessageRepository,
  withMessages,
  type MessageRepository,
} from "../db/message.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { createLogger } from "../lib/logger/logger";
import { createAppAuthorizer } from "./authorizer";
import { createChannelService } from "./channel.service";
import { createMessageService } from "./message.service";

let seed: Awaited<ReturnType<typeof seedAnnouncementModeration>>;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  seed = await seedAnnouncementModeration();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAnnouncementModeration();
});

function withService<T>(
  replace: (repository: MessageRepository) => MessageRepository,
  run: (service: ReturnType<typeof createMessageService>) => Promise<T>,
) {
  const logger = createLogger({ traceId: "unit-test-480" });
  return withMessages(env, (repository) =>
    withRoleAssignments(env, (roles) =>
      run(
        createMessageService(replace(repository), {
          authorizer: createAppAuthorizer(roles, { logger }),
        }),
      ),
    ),
  );
}

function actor(userId: string) {
  return {
    userId,
    traceId: "unit-test-480",
    reauthenticatedAt: new Date().toISOString(),
  };
}

it("#480 7-2 AC-3: 部署が欠けた行には全体管理者にもお知らせの操作を出さない", async () => {
  const roomId = seed.department.announcementChannelId;
  const principal = actor(seed.admin.userId);
  await withChannels(env, (repository) =>
    withRoleAssignments(env, async (roles) => {
      const channel = await repository.findForViewer(roomId, principal.userId);
      if (channel === null) throw new Error("テストのチャンネルがありません");
      const service = createChannelService(
        {
          ...repository,
          findForViewer: async () => ({ ...channel, departmentId: null }),
        },
        roles,
      );
      await expect(service.get(principal, roomId)).resolves.toMatchObject({
        moderation: null,
      });
    }),
  );
});

it("#480 7-2 AC-3: 添付の削除の印が後始末の前に確定する", async () => {
  const { admin, author, department } = seed;
  const { messageId, attachmentId } = await seedModeratedAttachment(
    department.announcementChannelId,
    author.userId,
  );
  await withService(
    (repository) => repository,
    (service) =>
      service.remove(actor(admin.userId), messageId, MODERATION_TEST_REASON),
  );
  expect(await attachmentDeletion(attachmentId)).toMatchObject({
    deleted_at: expect.any(String),
    deleted_by: admin.userId,
  });
});

it.each([
  ["NOT NULL constraint failed: announcement_deletions.message_id", true],
  ["UNIQUE constraint failed: announcement_deletions.message_id", true],
  ["通知の記録ができませんでした", false],
  ["NOT NULL constraint failed: announcement_deletions.deleted_by", false],
] as const)(
  "#480 7-2 AC-3: DB の応答 %s は対象の制約に限って変換し、元のエラーを保つ",
  async (message, precondition) => {
    const { admin, author, department } = seed;
    const roomId = department.announcementChannelId;
    const messageId = await seedModeratedMessage(roomId, author.userId);
    const original = new Error(message);
    await withDatabase(env, async (db) => {
      vi.spyOn(db, "batch").mockRejectedValue(original);
      const result = createMessageRepository(db).deleteByGlobalAdmin({
        roomId,
        messageId,
        userId: admin.userId,
        reason: MODERATION_TEST_REASON,
        deletedAt: new Date().toISOString(),
        traceId: "unit-test-480",
      });
      if (precondition) {
        await expect(result).rejects.toMatchObject({
          name: "AnnouncementDeletePreconditionError",
          message: "お知らせの直接削除の前提が変わりました",
          cause: original,
        });
      } else {
        await expect(result).rejects.toBe(original);
      }
    });
  },
);

it.each([
  ["admin", "company", true],
  ["admin", "department", false],
  ["admin", "inactive", false],
  ["owner", "department", false],
  ["otherOwner", "department", false],
  ["author", "none", false],
] as const)(
  "#480 7-2 AC-3: Service と SQL の許可が %s（%s）で一致する",
  async (role, scope, allowed) => {
    const userId = seed[role].userId;
    if (role === "admin" && scope === "department") {
      await env.DB.prepare(
        "UPDATE user_role_assignments SET scope_type = 'department', department_id = ? WHERE user_id = ?",
      )
        .bind(seed.otherDepartment.id, userId)
        .run();
    }
    if (scope === "inactive") await deactivateUser(userId);
    const roomId = seed.department.announcementChannelId;
    const senderId = role === "author" ? seed.owner.userId : seed.author.userId;
    const messageId = await seedModeratedMessage(roomId, senderId);
    const principal = actor(userId);
    const serviceWrite = vi.fn(async () => {});
    const serviceResult = withService(
      (repository) => ({ ...repository, deleteByGlobalAdmin: serviceWrite }),
      (service) => service.remove(principal, messageId, MODERATION_TEST_REASON),
    );
    if (allowed) await expect(serviceResult).resolves.toBeUndefined();
    else
      await expect(serviceResult).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(serviceWrite).toHaveBeenCalledTimes(allowed ? 1 : 0);
    const result = withMessages(env, (repository) =>
      repository.deleteByGlobalAdmin({
        messageId,
        userId,
        roomId,
        deletedAt: principal.reauthenticatedAt,
        traceId: principal.traceId,
        reason: MODERATION_TEST_REASON,
      }),
    );
    if (allowed) await expect(result).resolves.toBeUndefined();
    else
      await expect(result).rejects.toMatchObject({
        name: "AnnouncementDeletePreconditionError",
      });
    expect(await deletionRecords(messageId)).toHaveLength(allowed ? 1 : 0);
  },
);

it.each([
  ["role", "FORBIDDEN"],
  ["user", "FORBIDDEN"],
  ["deleted", "CONFLICT"],
  ["department", "CONFLICT"],
] as const)(
  "#480 7-2 AC-3・AC-9: 書き込み前に %s が変わると %s で取り消す",
  async (change, code) => {
    const { admin, author, department } = seed;
    const { messageId, attachmentId } = await seedModeratedAttachment(
      department.announcementChannelId,
      author.userId,
    );
    await expect(
      withService(
        (repository) => ({
          ...repository,
          async deleteByGlobalAdmin(input) {
            switch (change) {
              case "role":
                await env.DB.prepare(
                  "DELETE FROM user_role_assignments WHERE user_id = ?",
                )
                  .bind(admin.userId)
                  .run();
                break;
              case "user":
                await deactivateUser(admin.userId);
                break;
              case "deleted":
                await markDeleted(messageId, author.userId);
                break;
              case "department":
                await deactivateDepartment(department.id);
                break;
            }
            await repository.deleteByGlobalAdmin(input);
          },
        }),
        (service) =>
          service.remove(
            actor(admin.userId),
            messageId,
            MODERATION_TEST_REASON,
          ),
      ),
    ).rejects.toMatchObject({ code });
    expect(await messageRow(messageId)).toMatchObject({
      deleted_by: change === "deleted" ? author.userId : null,
    });
    expect(await attachmentDeletion(attachmentId)).toEqual({
      deleted_at: null,
      deleted_by: null,
    });
    expect(await directDeleteEffects(messageId)).toEqual({
      audits: [],
      notifications: [],
    });
    expect(await deletionRecords(messageId)).toEqual([]);
  },
);
