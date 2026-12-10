import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  attachmentDeletion,
  CHANGE_REQUEST_TEST_BODY,
  cleanupAnnouncementChangeRequests,
  EMERGENCY_DELETION_TEST_REASON,
  seedAnnouncementChangeRequests,
} from "../../test/announcement-moderation-fixtures";
import { insertAttachmentRow } from "../../test/attachment-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  deactivateDepartment,
  markDeleted,
  modifyTraceId,
} from "../../test/message-modify-fixtures";
import { newUlid } from "../lib/ulid";
import { listRoomChangeRequestMarks } from "./change-request.sql";
import { withDatabase, type Database } from "./database";
import {
  createEmergencyDeletionRepository,
  EmergencyDeletionDuplicateError,
  EmergencyDeletionPreconditionError,
} from "./emergency-deletion.repository";
import { deleteByGlobalAdmin, deleteIfModifiable } from "./message-modify.sql";

const now = "2026-12-09T00:00:00.000Z";
const decidedAt = "2026-12-09T00:01:00.000Z";
const losingTime = "2026-12-09T00:02:00.000Z";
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

afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM emergency_deletion_requests WHERE message_id = ?",
    ).bind(postId),
    env.DB.prepare("DELETE FROM message_attachments WHERE message_id = ?").bind(
      postId,
    ),
    env.DB.prepare(
      "DELETE FROM notifications WHERE user_id IN (?, ?) AND kind IN ('emergency_deletion.submitted', 'emergency_deletion.cancelled', 'emergency_deletion.approved', 'emergency_deletion.rejected')",
    ).bind(world.admin.userId, world.owner.userId),
    env.DB.prepare(
      "DELETE FROM audit_logs WHERE target_id = ? AND action IN ('emergency_deletion_request.create', 'emergency_deletion_request.cancel', 'emergency_deletion_request.approve', 'emergency_deletion_request.reject', 'message.delete')",
    ).bind(postId),
  ]);
  await cleanupAnnouncementChangeRequests();
});

function input() {
  return {
    id: newUlid(),
    messageId: postId,
    roomId: world.department.announcementChannelId,
    userId: world.owner.userId,
    recipientIds: [world.admin.userId],
    traceId: modifyTraceId(),
    reason: EMERGENCY_DELETION_TEST_REASON,
    now,
  };
}

function state() {
  return env.DB.prepare(
    "SELECT status, closed_at FROM emergency_deletion_requests WHERE message_id = ?",
  )
    .bind(postId)
    .first();
}

async function checkNoEffects() {
  expect(await state()).toBeNull();
  expect(
    await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND kind = 'emergency_deletion.submitted'",
    )
      .bind(world.admin.userId)
      .first("count"),
  ).toBe(0);
  expect(
    await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM audit_logs WHERE target_id = ? AND action = 'emergency_deletion_request.create'",
    )
      .bind(postId)
      .first("count"),
  ).toBe(0);
}

async function attachAndRequestChange(roomId: string) {
  const attachmentId = await insertAttachmentRow({
    roomId,
    messageId: postId,
    uploaderId: world.author.userId,
  });
  await env.DB.prepare(
    "INSERT INTO message_change_requests (id, message_id, requested_by, kind, status, created_at) VALUES (?, ?, ?, 'delete', 'pending', ?)",
  )
    .bind(newUlid(), postId, world.owner.userId, now)
    .run();
  return attachmentId;
}

async function decisionEffects(attachmentId: string) {
  const [request, message, attachment, change, notifications, audits] =
    await Promise.all([
      state(),
      env.DB.prepare("SELECT deleted_at, deleted_by FROM messages WHERE id = ?")
        .bind(postId)
        .first(),
      attachmentDeletion(attachmentId),
      env.DB.prepare(
        "SELECT status, resolved_at FROM message_change_requests WHERE message_id = ?",
      )
        .bind(postId)
        .first(),
      env.DB.prepare(
        "SELECT kind, user_id FROM notifications WHERE user_id IN (?, ?, ?) AND kind IN ('emergency_deletion.approved', 'emergency_deletion.rejected', 'emergency_deletion.cancelled', 'announcement.message_deleted') ORDER BY kind",
      )
        .bind(world.author.userId, world.owner.userId, world.admin.userId)
        .all(),
      env.DB.prepare(
        "SELECT action, actor_id FROM audit_logs WHERE target_id = ? AND result = 'success' AND action <> 'emergency_deletion_request.create' ORDER BY action",
      )
        .bind(postId)
        .all(),
    ]);
  return {
    request,
    message,
    attachment,
    change,
    notifications: notifications.results,
    audits: audits.results,
  };
}

function pauseBatch(db: Database) {
  let entered!: () => void;
  let resume!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const waitingDb = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "batch")
        return async (...args: Parameters<Database["batch"]>) => {
          entered();
          await paused;
          return target.batch(...args);
        };
      return Reflect.get(target, property, receiver);
    },
  });
  return { waitingDb, waiting, resume };
}

const competingOperations = [
  "approve",
  "reject",
  "cancel",
  "author",
  "direct",
] as const;
type CompetingOperation = (typeof competingOperations)[number];

function compete(
  db: Database,
  operation: CompetingOperation,
  write: ReturnType<typeof input>,
  at: string,
) {
  const repository = createEmergencyDeletionRepository(db);
  const admin = {
    ...write,
    userId: world.admin.userId,
    requestedBy: world.owner.userId,
    now: at,
  };
  switch (operation) {
    case "approve":
      return repository.approve(admin);
    case "reject":
      return repository.reject({ ...admin, reason: null });
    case "cancel":
      return repository.cancel({ ...write, now: at });
    case "author":
      return deleteIfModifiable(db, {
        ...write,
        userId: world.author.userId,
        deletedAt: at,
      });
    case "direct":
      return deleteByGlobalAdmin(db, {
        ...admin,
        deletedAt: at,
        reason: "[UNIT_TEST_482] 直接削除",
      });
  }
}

describe("#482 緊急削除の申請の書き込みと読み取り", () => {
  it("#482 AC-2: 決裁用の一覧は部屋の閲覧範囲と今の会社の権限の両方を確かめる", async () => {
    const write = input();
    await withDatabase(env, async (db) => {
      const repository = createEmergencyDeletionRepository(db);
      await repository.create(write);
      const review = () =>
        repository.list(world.admin.userId, {
          scope: "review",
          status: "pending",
          limit: 20,
        });
      expect(await review()).toMatchObject({
        reviewAllowed: true,
        items: [{ id: write.id }],
      });
      expect(
        await repository.list(world.owner.userId, {
          scope: "review",
          status: "pending",
          limit: 20,
        }),
      ).toMatchObject({ reviewAllowed: false, items: [] });
      await env.DB.prepare(
        "UPDATE channels SET deleted_at = ? WHERE room_id = ?",
      )
        .bind(now, write.roomId)
        .run();
      expect(await review()).toMatchObject({ reviewAllowed: true, items: [] });
      await env.DB.prepare(
        "UPDATE channels SET deleted_at = NULL WHERE room_id = ?",
      )
        .bind(write.roomId)
        .run();
      await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
        .bind(world.admin.userId)
        .run();
      expect(await review()).toMatchObject({ reviewAllowed: false, items: [] });
      await env.DB.prepare("UPDATE users SET is_active = 1 WHERE id = ?")
        .bind(world.admin.userId)
        .run();
      await env.DB.prepare(
        "DELETE FROM user_role_assignments WHERE user_id = ? AND scope_type = 'company'",
      )
        .bind(world.admin.userId)
        .run();
      expect(await review()).toMatchObject({ reviewAllowed: false, items: [] });
      await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
        .bind(world.owner.userId)
        .run();
      expect(
        await repository.list(world.owner.userId, {
          scope: "mine",
          status: "pending",
          limit: 20,
        }),
      ).toMatchObject({ items: [] });
    });
  });

  it.each(["approve", "reject"] as const)(
    "#482 AC-2: %s の通知に失敗したら決裁・投稿・監査をすべて取り消す",
    async (operation) => {
      const write = input();
      await withDatabase(env, async (db) => {
        const repository = createEmergencyDeletionRepository(db);
        await repository.create(write);
        await env.DB.prepare(
          `CREATE TRIGGER test_482_notification BEFORE INSERT ON notifications
        WHEN NEW.kind IN ('emergency_deletion.approved', 'emergency_deletion.rejected')
        BEGIN SELECT RAISE(ABORT, 'test_482_notification'); END`,
        ).run();
        try {
          const decision = {
            ...write,
            userId: world.admin.userId,
            requestedBy: world.owner.userId,
            reason: null,
          };
          await expect(repository[operation](decision)).rejects.toThrow();
        } finally {
          await env.DB.prepare("DROP TRIGGER test_482_notification").run();
        }
        expect(await state()).toEqual({ status: "pending", closed_at: null });
        expect(
          await env.DB.prepare("SELECT deleted_at FROM messages WHERE id = ?")
            .bind(postId)
            .first(),
        ).toEqual({ deleted_at: null });
        expect(
          await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM audit_logs WHERE target_id = ? AND action IN ('emergency_deletion_request.approve', 'emergency_deletion_request.reject')",
          )
            .bind(postId)
            .first("count"),
        ).toBe(0);
        expect(
          await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND kind IN ('emergency_deletion.approved', 'emergency_deletion.rejected')",
          )
            .bind(world.owner.userId)
            .first("count"),
        ).toBe(0);
      });
    },
  );

  it.each(["approve", "reject"] as const)(
    "#482 AC-2: %s は確定直前に会社の権限を失うと申請中のままにする",
    async (operation) => {
      const write = input();
      await withDatabase(env, async (db) => {
        const repository = createEmergencyDeletionRepository(db);
        await repository.create(write);
        await env.DB.prepare(
          "DELETE FROM user_role_assignments WHERE user_id = ? AND scope_type = 'company'",
        )
          .bind(world.admin.userId)
          .run();
        const decision = {
          ...write,
          userId: world.admin.userId,
          requestedBy: world.owner.userId,
          reason: null,
        };
        await expect(repository[operation](decision)).rejects.toBeInstanceOf(
          EmergencyDeletionPreconditionError,
        );
        expect(await state()).toEqual({ status: "pending", closed_at: null });
      });
    },
  );

  it.each([
    "normal",
    "archived",
    "inactive",
    "deleted",
    "cancelled",
    "missing",
  ] as const)(
    "#482 AC-2: 承認の batch は前提が %s に変わった後に副作用を残さない",
    async (condition) => {
      const write = input();
      const attachmentId = await attachAndRequestChange(write.roomId);
      await withDatabase(env, async (db) => {
        const repository = createEmergencyDeletionRepository(db);
        await repository.create(write);
        switch (condition) {
          case "normal":
            await env.DB.prepare(
              "UPDATE channels SET purpose = 'normal' WHERE room_id = ?",
            )
              .bind(write.roomId)
              .run();
            break;
          case "archived":
            await env.DB.prepare(
              "UPDATE channels SET deleted_at = ? WHERE room_id = ?",
            )
              .bind(now, write.roomId)
              .run();
            break;
          case "inactive":
            await deactivateDepartment(world.department.id);
            break;
          case "deleted":
            await markDeleted(postId, world.author.userId);
            break;
          case "cancelled":
            await repository.cancel(write);
            break;
          case "missing":
            await env.DB.prepare(
              "DELETE FROM emergency_deletion_requests WHERE id = ?",
            )
              .bind(write.id)
              .run();
            break;
        }
        const before = await decisionEffects(attachmentId);
        await expect(
          repository.approve({
            ...write,
            userId: world.admin.userId,
            requestedBy: world.owner.userId,
            now: decidedAt,
          }),
        ).rejects.toBeInstanceOf(EmergencyDeletionPreconditionError);
        expect(await decisionEffects(attachmentId)).toEqual(before);
      });
    },
  );

  it.each(
    competingOperations
      .flatMap((other) => [
        { winner: "approve" as const, loser: other },
        { winner: other, loser: "approve" as const },
      ])
      .slice(1),
  )(
    "#482 AC-2: $winner が $loser より先に確定すると勝った処理の副作用だけが残る",
    async ({ winner, loser }) => {
      const write = input();
      const attachmentId = await attachAndRequestChange(write.roomId);
      await withDatabase(env, async (db) => {
        await createEmergencyDeletionRepository(db).create(write);
        const { waitingDb, waiting, resume } = pauseBatch(db);
        const pending = compete(waitingDb, loser, write, losingTime).then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        let committed: Awaited<ReturnType<typeof decisionEffects>>;
        try {
          await waiting;
          await compete(db, winner, write, decidedAt);
          committed = await decisionEffects(attachmentId);
        } finally {
          resume();
          await pending;
        }
        const outcome = await pending;
        if (loser === "author") expect(outcome).toEqual({ value: 0 });
        else expect(outcome).toHaveProperty("error");
        expect(await decisionEffects(attachmentId)).toEqual(committed);

        const status = {
          approve: "approved",
          reject: "rejected",
          cancel: "cancelled",
          author: "void",
          direct: "void",
        }[winner];
        const action = {
          approve: "emergency_deletion_request.approve",
          reject: "emergency_deletion_request.reject",
          cancel: "emergency_deletion_request.cancel",
          author: "message.delete",
          direct: "announcement.message_delete",
        }[winner];
        const actor =
          winner === "author"
            ? world.author.userId
            : winner === "cancel"
              ? world.owner.userId
              : world.admin.userId;
        const notification = {
          approve: {
            kind: "emergency_deletion.approved",
            user_id: world.owner.userId,
          },
          reject: {
            kind: "emergency_deletion.rejected",
            user_id: world.owner.userId,
          },
          cancel: {
            kind: "emergency_deletion.cancelled",
            user_id: world.admin.userId,
          },
          direct: {
            kind: "announcement.message_deleted",
            user_id: world.author.userId,
          },
        };
        expect(committed.request).toMatchObject({ status });
        expect(committed.audits).toEqual([{ action, actor_id: actor }]);
        expect(committed.notifications).toEqual(
          winner === "author" ? [] : [notification[winner]],
        );
        const deleted =
          winner === "approve" || winner === "author" || winner === "direct";
        const mark = deleted
          ? { deleted_at: decidedAt, deleted_by: actor }
          : { deleted_at: null, deleted_by: null };
        expect(committed.message).toEqual(mark);
        expect(committed.attachment).toEqual(mark);
        expect(committed.change).toEqual(
          deleted
            ? { status: "resolved", resolved_at: decidedAt }
            : { status: "pending", resolved_at: null },
        );
      });
    },
  );

  it("#482 7-2 AC-7: 取消の対象行がなければ通知も監査も記録しない", async () => {
    const write = input();
    await expect(
      withDatabase(env, (db) =>
        createEmergencyDeletionRepository(db).cancel(write),
      ),
    ).rejects.toBeInstanceOf(EmergencyDeletionPreconditionError);
    expect(await state()).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND kind = 'emergency_deletion.cancelled'",
      )
        .bind(world.admin.userId)
        .first("count"),
    ).toBe(0);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM audit_logs WHERE target_id = ? AND action = 'emergency_deletion_request.cancel'",
      )
        .bind(postId)
        .first("count"),
    ).toBe(0);
  });

  it("#482 7-2 AC-7: 投稿者を改名しても申請一覧は投稿時の表示名を返す", async () => {
    const originalName = "testuser_482_before";
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE messages SET sender_display_name = ? WHERE id = ?",
      ).bind(originalName, postId),
      env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?").bind(
        "testuser_482_after",
        world.author.userId,
      ),
    ]);
    const write = input();
    const page = await withDatabase(env, async (db) => {
      const repository = createEmergencyDeletionRepository(db);
      await repository.create(write);
      return repository.list(world.owner.userId, {
        status: "pending",
        limit: 20,
      });
    });
    expect(page.items).toMatchObject([
      {
        id: write.id,
        message: {
          author: { id: world.author.userId, displayName: originalName },
        },
      },
    ]);
  });

  it("#482 7-2 AC-7: 通知する全体管理者が0人でも申請を記録する", async () => {
    await env.DB.prepare("DELETE FROM user_role_assignments WHERE user_id = ?")
      .bind(world.admin.userId)
      .run();
    const write = { ...input(), recipientIds: [] };
    await withDatabase(env, (db) =>
      createEmergencyDeletionRepository(db).create(write),
    );
    expect(await state()).toEqual({ status: "pending", closed_at: null });
  });

  it.each([
    ["投稿の削除", () => markDeleted(postId, world.author.userId)],
    [
      "オーナーの解任",
      () =>
        env.DB.prepare("DELETE FROM user_role_assignments WHERE user_id = ?")
          .bind(world.owner.userId)
          .run(),
    ],
    ["部署の無効化", () => deactivateDepartment(world.department.id)],
    [
      "通知先の交代",
      () =>
        env.DB.prepare(
          "UPDATE user_role_assignments SET user_id = ? WHERE user_id = ?",
        )
          .bind(world.reader.userId, world.admin.userId)
          .run(),
    ],
  ] as const)(
    "#482 7-2 AC-7: %s が確定した後は申請と副作用を残さない",
    async (_label, change) => {
      const write = input();
      await change();
      await expect(
        withDatabase(env, (db) =>
          createEmergencyDeletionRepository(db).create(write),
        ),
      ).rejects.toBeInstanceOf(EmergencyDeletionPreconditionError);
      await checkNoEffects();
    },
  );

  it("#482 7-2 AC-7: 通知の失敗を伝え、申請を取り消す", async () => {
    await env.DB.prepare(
      `CREATE TRIGGER unit_482_notification_failure BEFORE INSERT ON notifications
      WHEN NEW.kind = 'emergency_deletion.submitted'
      BEGIN SELECT RAISE(ABORT, 'unit_482_notification_failure'); END`,
    ).run();
    try {
      await expect(
        withDatabase(env, (db) =>
          createEmergencyDeletionRepository(db).create(input()),
        ),
      ).rejects.toHaveProperty("cause");
      await checkNoEffects();
    } finally {
      await env.DB.prepare("DROP TRIGGER unit_482_notification_failure").run();
    }
  });

  it("#482 7-2 AC-7: 終了済みの行は申請中の一意制約を占めない", async () => {
    const write = input();
    for (const status of ["cancelled", "void"])
      await env.DB.prepare(
        `INSERT INTO emergency_deletion_requests
        (id, message_id, requested_by, reason, status, closed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(newUlid(), postId, write.userId, write.reason, status, now, now)
        .run();
    await withDatabase(env, async (db) => {
      const repository = createEmergencyDeletionRepository(db);
      await repository.create(write);
      await expect(
        repository.create({ ...write, id: newUlid() }),
      ).rejects.toBeInstanceOf(EmergencyDeletionDuplicateError);
    });
  });

  it("#482 7-2 AC-7: 管理権限と閲覧者の有効性を一覧と印の読み取り時に判定する", async () => {
    const write = input();
    await withDatabase(env, async (db) => {
      const repository = createEmergencyDeletionRepository(db);
      const options = { status: "pending" as const, limit: 20 };
      await repository.create(write);
      expect(
        (await repository.list(world.admin.userId, options)).items.map(
          ({ id }) => id,
        ),
      ).toEqual([write.id]);
      await env.DB.prepare(
        "DELETE FROM user_role_assignments WHERE user_id = ?",
      )
        .bind(world.admin.userId)
        .run();
      expect(
        (await repository.list(world.admin.userId, options)).items,
      ).toEqual([]);
      expect(
        (await repository.list(world.owner.userId, options)).items.map(
          ({ id }) => id,
        ),
      ).toEqual([write.id]);
      await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
        .bind(world.owner.userId)
        .run();
      expect(
        (await repository.list(world.owner.userId, options)).items,
      ).toEqual([]);
      expect(
        (
          await listRoomChangeRequestMarks(db, {
            roomId: write.roomId,
            viewerId: world.owner.userId,
            limit: 100,
          })
        ).items,
      ).toEqual([]);
    });
  });

  it.each(["approved", "rejected"] as const)(
    "#482 7-2 AC-7: %s の一覧に決裁者と投稿者の名前を返す",
    async (status) => {
      const write = input();
      const rejectReason =
        status === "rejected" ? "[UNIT_TEST_482] 却下理由" : null;
      await env.DB.prepare(
        `INSERT INTO emergency_deletion_requests
      (id, message_id, requested_by, status, reason, created_at, decided_by, decided_at, reject_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          write.id,
          postId,
          write.userId,
          status,
          write.reason,
          now,
          world.admin.userId,
          now,
          rejectReason,
        )
        .run();
      const page = await withDatabase(env, (db) =>
        createEmergencyDeletionRepository(db).list(world.owner.userId, {
          status,
          limit: 20,
        }),
      );
      expect(page.items).toMatchObject([
        {
          id: write.id,
          status,
          rejectReason,
          decidedBy: {
            id: world.admin.userId,
            displayName: expect.any(String),
          },
          decidedAt: now,
          closedAt: null,
          message: {
            parentMessageId: null,
            author: {
              id: world.author.userId,
              displayName: expect.any(String),
            },
          },
        },
      ]);
    },
  );

  it.each([
    [
      "UNIQUE constraint failed: emergency_deletion_requests.message_id",
      EmergencyDeletionDuplicateError,
      "この投稿への緊急削除がすでに申請されています",
    ],
    [
      "NOT NULL constraint failed: emergency_deletion_requests.message_id",
      EmergencyDeletionPreconditionError,
      "緊急削除の申請の前提が変わりました",
    ],
    [
      "NOT NULL constraint failed: emergency_deletion_requests.status",
      EmergencyDeletionPreconditionError,
      "緊急削除の申請の前提が変わりました",
    ],
  ] as const)(
    "#482 7-2 AC-7: バッチの既知の制約違反を識別する（%s）",
    async (message, expected, text) => {
      const cause = new Error(message);
      const outer = new Error("[UNIT_TEST_482] バッチの失敗", { cause });
      await withDatabase(env, async (db) => {
        const repository = createEmergencyDeletionRepository(
          failingBatch(db, outer),
        );
        const causeMatch = expect.objectContaining({
          cause: outer,
          message: text,
          name: expected.name,
        });
        await expect(repository.create(input())).rejects.toBeInstanceOf(
          expected,
        );
        await expect(repository.create(input())).rejects.toEqual(causeMatch);
      });
    },
  );

  it("#482 7-2 AC-7: 他の制約と未知のエラーを専用エラーに変えない", async () => {
    const errors = [
      new Error(
        "NOT NULL constraint failed: emergency_deletion_requests.requested_by",
      ),
      new Error("UNIQUE constraint failed: emergency_deletion_requests.id"),
      new Error("[UNIT_TEST_482] DB の失敗"),
    ];
    await withDatabase(env, async (db) => {
      for (const error of errors)
        await expect(
          createEmergencyDeletionRepository(failingBatch(db, error)).create(
            input(),
          ),
        ).rejects.toBe(error);
    });
  });

  it("#482 7-2 AC-7: 拒否された本人の削除では保ち、直接削除と同じ更新で申請を無効にする", async () => {
    const write = input();
    await withDatabase(env, async (db) => {
      const repository = createEmergencyDeletionRepository(db);
      await repository.create(write);
      const deletion = {
        messageId: postId,
        roomId: write.roomId,
        traceId: write.traceId,
        deletedAt: now,
      };
      expect(
        await deleteIfModifiable(db, {
          ...deletion,
          userId: world.reader.userId,
        }),
      ).toBe(0);
      expect(await state()).toEqual({ status: "pending", closed_at: null });
      await deleteByGlobalAdmin(db, {
        ...deletion,
        userId: world.admin.userId,
        reason: "[UNIT_TEST_482] 直接削除",
      });
      expect(await state()).toEqual({ status: "void", closed_at: now });
      await expect(repository.cancel(write)).rejects.toBeInstanceOf(
        EmergencyDeletionPreconditionError,
      );
    });
  });
});

function failingBatch(db: Database, error: Error): Database {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property === "batch") return () => Promise.reject(error);
      return Reflect.get(target, property, receiver);
    },
  });
}
