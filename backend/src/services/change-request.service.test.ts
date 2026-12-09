import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChangeRequestKind } from "../../../shared/announcement-rules";
import {
  CHANGE_REQUEST_TEST_BODY,
  cleanupAnnouncementChangeRequests,
  seedAnnouncementChangeRequests,
} from "../../test/announcement-moderation-fixtures";
import { makeOwner } from "../../test/department-fixtures";
import { deactivateUser } from "../../test/dm-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  archiveChannel,
  markDeleted,
  modifyTraceId,
} from "../../test/message-modify-fixtures";
import {
  ChangeRequestDuplicateError,
  ChangeRequestPreconditionError,
  createChangeRequestRepository,
  type ChangeRequestRepository,
} from "../db/change-request.repository";
import { withDatabase } from "../db/database";
import { createMessageRepository } from "../db/message.repository";
import { createRoleAssignmentRepository } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { createLogger } from "../lib/logger/logger";
import { newUlid } from "../lib/ulid";
import { createAppAuthorizer } from "./authorizer";
import { createChangeRequestService } from "./change-request.service";
import { createMessageService } from "./message.service";

let world: Awaited<ReturnType<typeof seedAnnouncementChangeRequests>>;
let messageId: string;
const roomId = () => world.department.announcementChannelId;

beforeEach(async () => {
  world = await seedAnnouncementChangeRequests();
  messageId = await insertMessage({
    roomId: roomId(),
    senderId: world.author.userId,
    body: CHANGE_REQUEST_TEST_BODY,
  });
});
afterEach(cleanupAnnouncementChangeRequests);

function insertRequest({
  kind = "edit",
  by = world.owner.userId,
}: { kind?: "edit" | "delete"; by?: string } = {}) {
  return env.DB.prepare(
    "INSERT INTO message_change_requests (id, message_id, requested_by, kind, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
  )
    .bind(newUlid(), messageId, by, kind, "2026-12-09T00:00:00.000Z")
    .run();
}

async function removeOwner() {
  await env.DB.prepare(
    "DELETE FROM user_role_assignments WHERE user_id = ? AND scope_type = 'department'",
  )
    .bind(world.owner.userId)
    .run();
}

async function effects() {
  return env.DB.prepare(
    `SELECT
    (SELECT COUNT(*) FROM message_change_requests WHERE message_id = ?1) AS requests,
    (SELECT COUNT(*) FROM notifications WHERE message_id = ?1) AS notifications,
    (SELECT COUNT(*) FROM audit_logs WHERE target_id = ?1) AS audits`,
  )
    .bind(messageId)
    .first();
}

function withInterleaving<T>(
  override: (
    repository: ChangeRequestRepository,
  ) => Partial<ChangeRequestRepository>,
  test: (service: ReturnType<typeof createChangeRequestService>) => Promise<T>,
) {
  return withDatabase(env, (db) => {
    const repository = createChangeRequestRepository(db);
    const messages = createMessageRepository(db);
    const authorizer = createAppAuthorizer(createRoleAssignmentRepository(db), {
      logger: createLogger({ traceId: modifyTraceId() }),
    });
    return test(
      createChangeRequestService(
        { ...repository, ...override(repository) },
        messages,
        createMessageService(messages, { authorizer }),
        { authorizer },
      ),
    );
  });
}

describe("#481 Service の確認と DB の間に確定した変更", () => {
  it("#481 7-2 AC-6: 投稿の確認後に読み取りの立場がなくなったら404を返す", async () => {
    const actor = { userId: world.owner.userId, traceId: modifyTraceId() };
    await expect(
      withInterleaving(
        () => ({
          listForViewer() {
            return Promise.resolve({ audience: null, items: [] });
          },
        }),
        (service) => service.list(actor, messageId),
      ),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      userMessage: "チャンネルが見つかりません",
    });
  });

  it("#481 AC-3: 要約の直前にオーナーが交代したら前任者自身の依頼だけを返す", async () => {
    await insertRequest();
    await insertRequest({ kind: "delete", by: world.reader.userId });
    const actor = { userId: world.owner.userId, traceId: modifyTraceId() };
    const result = await withInterleaving(
      (repository) => ({
        async listRoomMarks(input) {
          await removeOwner();
          await makeOwner(world.reader.userId, world.department.id);
          return repository.listRoomMarks(input);
        },
      }),
      (service) => service.roomMarks(actor, roomId(), { limit: 100 }),
    );
    expect(result).toEqual({
      items: [{ messageId, kind: "edit" }],
      nextCursor: null,
    });
  });

  it.each(["author", "owner"] as const)(
    "#481 AC-3: 要約の直前に利用者 %s が無効になったら空を返す",
    async (who) => {
      await insertRequest();
      const actor = { userId: world[who].userId, traceId: modifyTraceId() };
      await expect(
        withInterleaving(
          (repository) => ({
            async listRoomMarks(input) {
              await deactivateUser(actor.userId);
              return repository.listRoomMarks(input);
            },
          }),
          (service) => service.roomMarks(actor, roomId(), { limit: 100 }),
        ),
      ).resolves.toEqual({ items: [], nextCursor: null });
    },
  );

  it.each([
    ["オーナーの解除", removeOwner, "FORBIDDEN"],
    ["利用者の無効化", () => deactivateUser(world.owner.userId), "NOT_FOUND"],
    ["チャンネルのアーカイブ", () => archiveChannel(roomId()), "NOT_FOUND"],
  ] as const)(
    "#481 AC-3: 詳細を読む直前の%sで中身を返さない",
    async (_label, interrupt, code) => {
      await insertRequest({ by: world.admin.userId });
      const actor = { userId: world.owner.userId, traceId: modifyTraceId() };
      await expect(
        withInterleaving(
          (repository) => ({
            async listForViewer(input) {
              await interrupt();
              return repository.listForViewer(input);
            },
          }),
          (service) => service.list(actor, messageId),
        ),
      ).rejects.toMatchObject({ code });
    },
  );

  it.each([
    ["オーナーの解除", removeOwner, "FORBIDDEN"],
    ["チャンネルのアーカイブ", () => archiveChannel(roomId()), "NOT_FOUND"],
    [
      "投稿の削除",
      () => markDeleted(messageId, world.author.userId),
      "CONFLICT",
    ],
  ] as const)(
    "#481 7-2 AC-6: 作成の直前に%sが起きたら再確認した状態のエラーを返す",
    async (_label, interrupt, code) => {
      const actor = { userId: world.owner.userId, traceId: modifyTraceId() };
      await expect(
        withInterleaving(
          (repository) => ({
            async create(input) {
              await interrupt();
              return repository.create(input);
            },
          }),
          (service) => service.create(actor, messageId, { kind: "edit" }),
        ),
      ).rejects.toMatchObject({ code });
      expect(await effects()).toEqual({
        requests: 0,
        notifications: 0,
        audits: 0,
      });
    },
  );

  it("#481 7-2 AC-6: 重複と前提変更を分け、未知の失敗は同じ例外を返す", async () => {
    const actor = { userId: world.owner.userId, traceId: modifyTraceId() };
    const execute = (error: Error) =>
      withInterleaving(
        () => ({
          create() {
            return Promise.reject(error);
          },
        }),
        (service) => service.create(actor, messageId, { kind: "edit" }),
      );
    const failure = new Error("[UNIT_TEST_481] 書き込みの失敗");
    await expect(execute(failure)).rejects.toBe(failure);
    const duplicate = new ChangeRequestDuplicateError(failure);
    await expect(execute(duplicate)).rejects.toMatchObject({
      code: "CONFLICT",
      userMessage: "すでに依頼されています",
      cause: duplicate,
    });
    const precondition = new ChangeRequestPreconditionError(failure);
    await expect(execute(precondition)).rejects.toMatchObject({
      code: "CONFLICT",
      userMessage: "状態が変わりました。読み込み直してください",
      cause: precondition,
    });
  });
});

describe("#481 7-2 AC-6: サービスと作成バッチの役割判定", () => {
  const changeAdminScope = () =>
    env.DB.prepare(
      "UPDATE user_role_assignments SET scope_type = 'department', department_id = ? WHERE user_id = ? AND role_id = 'role_global_admin'",
    )
      .bind(world.department.id, world.admin.userId)
      .run();
  const changeOwnerScope = () =>
    env.DB.prepare(
      "UPDATE user_role_assignments SET scope_type = 'company', department_id = NULL WHERE user_id = ? AND role_id = 'role_owner'",
    )
      .bind(world.owner.userId)
      .run();

  const roleCases: {
    label: string;
    viewer: "admin" | "owner" | "reader";
    allowed: readonly ChangeRequestKind[];
    setup?: () => Promise<unknown>;
  }[] = [
    { label: "全体管理者", viewer: "admin", allowed: ["edit"] },
    {
      label: "担当部署のオーナー",
      viewer: "owner",
      allowed: ["edit", "delete"],
    },
    { label: "一般社員", viewer: "reader", allowed: [] },
    {
      label: "部署範囲の全体管理者ロール",
      viewer: "admin",
      allowed: [],
      setup: changeAdminScope,
    },
    {
      label: "会社範囲のオーナーロール",
      viewer: "owner",
      allowed: [],
      setup: changeOwnerScope,
    },
    {
      label: "他部署のオーナー",
      viewer: "reader",
      allowed: [],
      setup: () => makeOwner(world.reader.userId, world.otherDepartment.id),
    },
    {
      label: "全体管理者と担当部署のオーナーを兼務",
      viewer: "admin",
      allowed: ["edit"],
      setup: async () => {
        await removeOwner();
        await makeOwner(world.admin.userId, world.department.id);
      },
    },
    {
      label: "無効な全体管理者",
      viewer: "admin",
      allowed: [],
      setup: () => deactivateUser(world.admin.userId),
    },
    {
      label: "無効なオーナー",
      viewer: "owner",
      allowed: [],
      setup: () => deactivateUser(world.owner.userId),
    },
  ];

  it.each(roleCases)(
    "#481 7-2 AC-6: $label の編集・削除の依頼を同じ条件で判定する",
    async ({ viewer, allowed, setup }) => {
      await setup?.();
      const actor = { userId: world[viewer].userId, traceId: modifyTraceId() };
      const secondPost = await insertMessage({
        roomId: roomId(),
        senderId: world.author.userId,
        body: CHANGE_REQUEST_TEST_BODY,
      });
      for (const kind of ["edit", "delete"] as const) {
        const viaService = withInterleaving(
          () => ({}),
          (service) => service.create(actor, messageId, { kind }),
        );
        const viaBatch = () =>
          withDatabase(env, (db) =>
            createChangeRequestRepository(db).create({
              id: newUlid(),
              messageId: secondPost,
              roomId: roomId(),
              userId: actor.userId,
              traceId: actor.traceId,
              kind,
              reason: null,
              createdAt: "2026-12-09T00:00:00.000Z",
            }),
          );
        if (allowed.includes(kind)) {
          await expect(viaService).resolves.toMatchObject({
            status: "pending",
            kind,
          });
          await expect(viaBatch()).resolves.toBeUndefined();
        } else {
          await expect(viaService).rejects.toBeInstanceOf(AppError);
          await expect(viaBatch()).rejects.toBeInstanceOf(
            ChangeRequestPreconditionError,
          );
        }
      }
    },
  );
});
