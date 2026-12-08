import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachmentDeletion,
  cleanupAnnouncementModeration,
  deleteAnnouncement,
  deletionRecords,
  directDeleteEffects,
  MODERATION_TEST_BODY,
  MODERATION_TEST_REASON,
  moderationSearchDocuments,
  seedAnnouncementModeration,
  seedModeratedAttachment,
  seedModeratedMessage,
} from "../../test/announcement-moderation-fixtures";
import { API_ORIGIN, apiRequest } from "../../test/api-request";
import { SESSION_COOKIE } from "../../test/auth-fixtures";
import {
  insertChannel,
  insertMember,
  TEST_TAG,
} from "../../test/department-fixtures";
import {
  archiveChannel,
  deactivateDepartment,
  editMessage,
  failureAuditLines,
  markDeleted,
  messageRow,
  newSessionFor,
} from "../../test/message-modify-fixtures";
import { testId } from "../../test/role-fixtures";
import { app } from "../index";

let seed: Awaited<ReturnType<typeof seedAnnouncementModeration>>;
let lines: string[];

const payload = { reason: MODERATION_TEST_REASON };
const roomId = () => seed.department.announcementChannelId;
const post = () => seedModeratedMessage(roomId(), seed.author.userId);

beforeEach(async () => {
  lines = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) =>
    lines.push(String(line)),
  );
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  seed = await seedAnnouncementModeration();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAnnouncementModeration();
});

async function expectNoDeletion(id: string) {
  expect(await messageRow(id)).toMatchObject({
    body: MODERATION_TEST_BODY,
    deleted_at: null,
    deleted_by: null,
  });
  expect(await directDeleteEffects(id)).toEqual({
    audits: [],
    notifications: [],
  });
}

describe("#480 お知らせ専用チャンネルの直接削除", () => {
  it.each([
    [undefined, false],
    ["text/plain", false],
    ["text/application/json", false],
    ["application/json-extra", false],
    ["application/vnd.notice+json", true],
    ["application/json;  charset=UTF-8", true],
    ["application/json; charset=UTF-8;version=two", true],
  ] as const)(
    "#480 7-2 AC-8: 本文の媒体形式 %s を検証する",
    async (contentType, accepted) => {
      const id = await post();
      const response = await app.request(
        `/api/messages/${id}`,
        {
          method: "DELETE",
          body: new TextEncoder().encode(JSON.stringify(payload)),
          headers: {
            Origin: API_ORIGIN,
            Cookie: `${SESSION_COOKIE}=${seed.admin.token}`,
            ...(contentType === undefined
              ? {}
              : { "Content-Type": contentType }),
          },
        },
        env,
      );
      expect(response.status).toBe(accepted ? 204 : 422);
      if (!accepted) {
        expect(await response.json()).toEqual({
          code: "VALIDATION_ERROR",
          message: "入力内容を確かめてください",
          fields: [],
        });
        await expectNoDeletion(id);
      }
    },
  );

  it("#480 7-2 AC-8: 本文が空なら JSON の指定があっても本人が削除できる", async () => {
    const id = await post();
    const response = await apiRequest("DELETE", `/api/messages/${id}`, {
      token: seed.author.token,
      headers: { "Content-Type": "application/json" },
    });
    expect(response.status).toBe(204);
    expect(await directDeleteEffects(id)).toMatchObject({
      audits: [{ action: "message.delete", result: "success" }],
      notifications: [],
    });
  });

  it("#480 7-2 AC-9: 削除済みと読み取り専用は古い再認証でも区別して返す", async () => {
    const deleted = await post();
    const active = await post();
    await markDeleted(deleted, seed.author.userId);
    await deactivateDepartment(seed.department.id);
    const token = await newSessionFor(seed.admin.userId, 6 * 60_000);
    const deletedResponse = await deleteAnnouncement(deleted, token, payload);
    expect(deletedResponse.status).toBe(409);
    expect(await deletedResponse.json()).toMatchObject({
      code: "CONFLICT",
      message: "このメッセージはすでに削除されています",
    });
    const readOnlyResponse = await deleteAnnouncement(active, token, payload);
    expect(readOnlyResponse.status).toBe(409);
    expect(await readOnlyResponse.json()).toMatchObject({
      code: "CONFLICT",
      message: "部署が無効のため、このチャンネルは読み取り専用です",
    });
    await expectNoDeletion(active);
  });

  it("#480 7-2 AC-3: 直接削除の記録が先に存在すると競合を返す", async () => {
    const id = await post();
    await env.DB.prepare(
      "INSERT INTO announcement_deletions (id, message_id, deleted_by, reason, deleted_at) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(
        testId("REC480"),
        id,
        seed.admin.userId,
        MODERATION_TEST_REASON,
        new Date().toISOString(),
      )
      .run();
    const before = await deletionRecords(id);
    const response = await deleteAnnouncement(id, seed.admin.token, payload);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "CONFLICT",
      message: "状態が変わりました。読み込み直してください",
    });
    await expectNoDeletion(id);
    expect(await deletionRecords(id)).toEqual(before);
  });

  it("#480 7-2 AC-3: 投稿と添付の索引が消え、添付が後始末される", async () => {
    const { messageId, attachmentId } = await seedModeratedAttachment(
      roomId(),
      seed.author.userId,
    );
    expect(await moderationSearchDocuments(messageId)).toEqual([
      "attachment",
      "message",
    ]);
    expect(
      (await deleteAnnouncement(messageId, seed.admin.token, payload)).status,
    ).toBe(204);
    expect(await attachmentDeletion(attachmentId)).toBeNull();
    expect(await moderationSearchDocuments(messageId)).toEqual([]);
  });

  it("#480 7-2 AC-3: 通知の保存が失敗すると削除の記録・投稿・添付・監査を確定しない", async () => {
    const { messageId, attachmentId } = await seedModeratedAttachment(
      roomId(),
      seed.author.userId,
    );
    await env.DB.prepare(
      `CREATE TRIGGER unit_test_480_notification_failure
      BEFORE INSERT ON notifications WHEN NEW.kind = 'announcement.message_deleted'
      BEGIN SELECT RAISE(ABORT, 'unit_test_480_notification_failure: NOT NULL constraint failed: announcement_deletions.message_id'); END`,
    ).run();
    try {
      const response = await deleteAnnouncement(
        messageId,
        seed.admin.token,
        payload,
      );
      expect(response.status).toBe(500);
      await expectNoDeletion(messageId);
      expect(await attachmentDeletion(attachmentId)).toEqual({
        deleted_at: null,
        deleted_by: null,
      });
      expect(await moderationSearchDocuments(messageId)).toEqual([
        "attachment",
        "message",
      ]);
      expect(await deletionRecords(messageId)).toEqual([]);
    } finally {
      await env.DB.prepare(
        "DROP TRIGGER unit_test_480_notification_failure",
      ).run();
    }
  });

  it.each([false, true])(
    "#480 7-2 AC-3・AC-8・AC-9: 未参加の全体管理者が理由つきで直接削除できる（返信 %s）",
    async (reply) => {
      const id = reply
        ? await seedModeratedMessage(roomId(), seed.author.userId, await post())
        : await post();
      const response = await deleteAnnouncement(id, seed.admin.token, {
        reason: `  ${MODERATION_TEST_REASON}  `,
      });
      expect(response.status).toBe(204);
      expect(await response.text()).toBe("");
      const row = await messageRow(id);
      expect(row).toMatchObject({
        deleted_by: seed.admin.userId,
        body: MODERATION_TEST_BODY,
      });
      expect(row?.deleted_at).toEqual(expect.any(String));
      const records = await deletionRecords(id);
      expect(records).toEqual([
        {
          id: expect.any(String),
          message_id: id,
          deleted_by: seed.admin.userId,
          reason: MODERATION_TEST_REASON,
          deleted_at: row?.deleted_at,
        },
      ]);
      const { audits, notifications } = await directDeleteEffects(id);
      expect(audits).toEqual([
        {
          actor_id: seed.admin.userId,
          action: "announcement.message_delete",
          target_type: "message",
          result: "success",
          detail: expect.any(String),
        },
      ]);
      expect(JSON.parse(audits[0]?.detail ?? "null")).toEqual({
        roomId: roomId(),
        reason: MODERATION_TEST_REASON,
      });
      expect(notifications).toEqual([
        {
          id: expect.any(String),
          user_id: seed.author.userId,
          room_id: roomId(),
          message_id: id,
          target_id: records[0]?.id,
          kind: "announcement.message_deleted",
        },
      ]);
    },
  );

  it.each([undefined, {}, { reason: " \n\t　" }, { reason: "あ".repeat(501) }])(
    "#480 7-2 AC-8: 直接削除の理由が範囲外なら 422 を返す（%j）",
    async (body) => {
      const id = await post();
      const response = await deleteAnnouncement(id, seed.admin.token, body);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields: ["reason"],
      });
      await expectNoDeletion(id);
    },
  );

  it.each([1, 500])(
    "#480 7-2 AC-8: 空白を除いて %s 文字の理由で成功する",
    async (length) => {
      const id = await post();
      const reason = "あ".repeat(length);
      expect(
        (
          await deleteAnnouncement(id, seed.admin.token, {
            reason: `　${reason}\n`,
          })
        ).status,
      ).toBe(204);
      expect(await deletionRecords(id)).toEqual([
        expect.objectContaining({ reason }),
      ]);
    },
  );

  it.each(["\0理由", "理由\0続き"])(
    "#480 7-2 AC-8: DB の文字数と食い違う理由 %j は 422 になり何も確定しない",
    async (reason) => {
      const { messageId: id, attachmentId } = await seedModeratedAttachment(
        roomId(),
        seed.author.userId,
      );
      const response = await deleteAnnouncement(id, seed.admin.token, {
        reason,
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "理由に使用できない文字があります",
        fields: ["reason"],
      });
      expect(await deletionRecords(id)).toEqual([]);
      expect(await attachmentDeletion(attachmentId)).toMatchObject({
        deleted_at: null,
        deleted_by: null,
      });
      await expectNoDeletion(id);
    },
  );

  it("#480 7-2 AC-8: 投稿者以外の全体管理者の監査検索には理由の原文を返さない", async () => {
    const id = await post();
    expect(
      (await deleteAnnouncement(id, seed.admin.token, payload)).status,
    ).toBe(204);
    const response = await apiRequest("POST", "/api/admin/audit-logs/search", {
      token: seed.admin.token,
      body: {
        action: "announcement.message_delete",
        targetType: "message",
        targetId: id,
      },
    });
    expect(response.status).toBe(200);
    const result: unknown = await response.json();
    expect(result).toMatchObject({
      items: [
        {
          action: "announcement.message_delete",
          reason: "理由あり",
          target: { id, type: "message" },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(MODERATION_TEST_REASON);
  });

  it.each(["owner", "otherOwner", "author"] as const)(
    "#480 7-2 AC-3: %s による他人の投稿の直接削除は拒否を監査する",
    async (role) => {
      const id = await seedModeratedMessage(roomId(), seed.admin.userId);
      const response = await deleteAnnouncement(id, seed[role].token, payload);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "FORBIDDEN",
        message: "他の人の投稿は編集・削除できません",
      });
      await expectNoDeletion(id);
      expect(failureAuditLines(lines)).toEqual([
        expect.objectContaining({
          body: "message.delete",
          attributes: expect.objectContaining({
            target: id,
            reason: "not_author",
          }),
        }),
      ]);
    },
  );

  it("#480 7-2 AC-3: 未認証の直接削除と全体管理者による他人の編集を拒否する", async () => {
    const id = await post();
    expect((await deleteAnnouncement(id, null, payload)).status).toBe(401);
    expect(
      (await editMessage(id, { body: "[UNIT_TEST_480]変更" }, seed.admin.token))
        .status,
    ).toBe(403);
    await expectNoDeletion(id);
  });

  it("#480 7-2 AC-9: 再認証が古いと 403 になり書き込まない", async () => {
    const id = await post();
    const stale = await newSessionFor(seed.admin.userId, 6 * 60_000);
    const response = await deleteAnnouncement(id, stale, payload);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "REAUTH_REQUIRED" });
    await expectNoDeletion(id);
  });

  it.each(["inactive", "archived", "deleted"] as const)(
    "#480 7-2 AC-9: 状態 %s に応じて拒否する",
    async (state) => {
      const id = await post();
      if (state === "inactive") await deactivateDepartment(seed.department.id);
      if (state === "archived") await archiveChannel(roomId());
      if (state === "deleted") await markDeleted(id, seed.author.userId);
      const before = await messageRow(id);
      const response = await deleteAnnouncement(id, seed.admin.token, payload);
      expect(response.status).toBe(state === "archived" ? 404 : 409);
      expect(await messageRow(id)).toEqual(before);
      expect(await directDeleteEffects(id)).toEqual({
        audits: [],
        notifications: [],
      });
    },
  );

  it.each(["own", "other", "hidden", "missing"] as const)(
    "#480 7-2 AC-8: 本文の構文と型を先に確認し、%s の本文なしと理由つきは認可後に分ける",
    async (target) => {
      const defaultRoom = seed.department.dedicatedChannelId;
      const targetRoom =
        target === "hidden"
          ? await insertChannel({
              name: `${TEST_TAG}非公開480`,
              purpose: "normal",
              departmentId: seed.department.id,
              visibility: "private",
            })
          : defaultRoom;
      const id =
        target === "missing"
          ? testId("NO480")
          : await seedModeratedMessage(
              targetRoom,
              target === "own" ? seed.admin.userId : seed.author.userId,
            );
      await insertMember(defaultRoom, seed.admin.userId);
      const token = seed.admin.token;
      const malformed = await app.request(
        `/api/messages/${id}`,
        {
          method: "DELETE",
          body: "{",
          headers: {
            Origin: API_ORIGIN,
            Cookie: `${SESSION_COOKIE}=${token}`,
            "Content-Type": "application/json",
          },
        },
        env,
      );
      expect(malformed.status).toBe(422);
      expect(await malformed.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields: [],
      });
      for (const body of [{ reason: 3 }, { extra: "値" }, []]) {
        const response = await deleteAnnouncement(id, token, body);
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({
          code: "VALIDATION_ERROR",
          ...("reason" in body ? { fields: ["reason"] } : {}),
        });
      }
      const reason = await deleteAnnouncement(id, token, payload);
      expect(reason.status).toBe(
        target === "own" ? 422 : target === "other" ? 403 : 404,
      );
      if (target === "own")
        expect(await reason.json()).toMatchObject({ fields: ["reason"] });
      expect(await directDeleteEffects(id)).toEqual({
        audits: [],
        notifications: [],
      });
      const before = await messageRow(id);
      const without = await deleteAnnouncement(id, token);
      expect(without.status).toBe(
        target === "own" ? 204 : target === "other" ? 403 : 404,
      );
      if (target === "own") {
        expect(await messageRow(id)).toMatchObject({
          deleted_by: seed.admin.userId,
        });
        expect(await directDeleteEffects(id)).toMatchObject({
          audits: [{ action: "message.delete", result: "success" }],
          notifications: [],
        });
      } else {
        expect(await messageRow(id)).toEqual(before);
        expect(await directDeleteEffects(id)).toEqual({
          audits: [],
          notifications: [],
        });
        expect(failureAuditLines(lines)).toHaveLength(
          target === "other" ? 2 : 0,
        );
      }
    },
  );

  it.each([false, true])(
    "#480 7-2 AC-3: 同時の削除は一方だけ確定する（本人の削除を含む %s）",
    async (own) => {
      const id = await post();
      const responses = await Promise.all([
        deleteAnnouncement(id, seed.admin.token, payload),
        own
          ? deleteAnnouncement(id, seed.author.token)
          : deleteAnnouncement(id, seed.admin.token, payload),
      ]);
      expect(responses.map(({ status }) => status).sort()).toEqual([204, 409]);
      const directWon = responses[0]?.status === 204 || !own;
      const row = await messageRow(id);
      expect(row?.deleted_by).toBe(
        directWon ? seed.admin.userId : seed.author.userId,
      );
      const { audits, notifications } = await directDeleteEffects(id);
      expect(audits.map(({ action }) => action)).toEqual([
        directWon ? "announcement.message_delete" : "message.delete",
      ]);
      expect(await deletionRecords(id)).toHaveLength(directWon ? 1 : 0);
      expect(notifications).toHaveLength(directWon ? 1 : 0);
    },
  );

  it("#480 7-2 AC-10・3-4 AC-4: 投稿者だけが通知の一覧と既読応答で理由を受け取る", async () => {
    const id = await post();
    expect(
      (await deleteAnnouncement(id, seed.admin.token, payload)).status,
    ).toBe(204);
    const path = "/api/me/notifications";
    const response = await apiRequest("GET", path, {
      token: seed.author.token,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [
        {
          reason: MODERATION_TEST_REASON,
          kind: "announcement.message_deleted",
        },
      ],
    });
    const {
      notifications: [notification],
    } = await directDeleteEffects(id);
    const readPath = `${path}/${notification?.id}/read`;
    for (const person of [seed.admin, seed.owner]) {
      const list = await apiRequest("GET", path, { token: person.token });
      expect(await list.json()).toMatchObject({ items: [] });
      expect(
        (await apiRequest("POST", readPath, { token: person.token })).status,
      ).toBe(404);
    }
    const read = await apiRequest("POST", readPath, {
      token: seed.author.token,
    });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      reason: MODERATION_TEST_REASON,
      readAt: expect.any(String),
    });
  });

  it.each([
    ["admin", "admin"],
    ["owner", "owner"],
    ["otherOwner", null],
    ["author", null],
  ] as const)(
    "#480 7-2 AC-3: 詳細は %s に moderation %s を返す",
    async (role, value) => {
      const token = seed[role].token;
      const response = await apiRequest("GET", `/api/channels/${roomId()}`, {
        token,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toHaveProperty("moderation", value);
      const ordinary = await apiRequest(
        "GET",
        `/api/channels/${seed.department.dedicatedChannelId}`,
        { token },
      );
      expect(ordinary.status).toBe(200);
      expect(await ordinary.json()).toHaveProperty("moderation", null);
      expect(failureAuditLines(lines)).toEqual([]);
    },
  );
});
