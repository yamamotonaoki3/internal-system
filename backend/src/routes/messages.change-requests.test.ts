import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHANGE_REQUEST_TEST_BODY,
  CHANGE_REQUEST_TEST_REASON,
  cleanupAnnouncementChangeRequests,
  deleteAnnouncement,
  seedAnnouncementChangeRequests,
} from "../../test/announcement-moderation-fixtures";
import { apiRequest } from "../../test/api-request";
import { insertDm } from "../../test/dm-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  deactivateDepartment,
  deleteMessage,
  editMessage,
  failureAuditLines,
  markDeleted,
  newSessionFor,
} from "../../test/message-modify-fixtures";
import { encodeCursor } from "../lib/cursor";
import { newUlid } from "../lib/ulid";

let seed: Awaited<ReturnType<typeof seedAnnouncementChangeRequests>>;
let postId: string;

const details = () => `/api/messages/${postId}/change-requests`;
const roomId = () => seed.department.announcementChannelId;
const marks = (id = roomId()) => `/api/rooms/${id}/change-request-marks`;
const request = (token: string | null, body: unknown, path = details()) =>
  apiRequest("POST", path, { token, body });

beforeEach(async () => {
  seed = await seedAnnouncementChangeRequests();
  postId = await insertMessage({
    roomId: roomId(),
    senderId: seed.author.userId,
    body: CHANGE_REQUEST_TEST_BODY,
  });
});

afterEach(cleanupAnnouncementChangeRequests);

describe("#481 お知らせの編集・削除の依頼", () => {
  it("#481 7-2 AC-6: 存在しない投稿は依頼の作成と閲覧で同じ404にする", async () => {
    const path = `/api/messages/${newUlid()}/change-requests`;
    const created = await request(seed.owner.token, { kind: "edit" }, path);
    const listed = await apiRequest("GET", path, { token: seed.owner.token });
    for (const response of [created, listed]) {
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: "NOT_FOUND",
        message: "チャンネルが見つかりません",
      });
    }
    expect((await request(null, { kind: "edit" })).status).toBe(401);
  });

  it("#481 7-2 AC-6: 見える通常チャンネルとDMは対象外として扱う", async () => {
    const dmRoom = await insertDm(seed.owner.userId, seed.author.userId);
    for (const visibleRoom of [seed.department.dedicatedChannelId, dmRoom]) {
      const id = await insertMessage({
        roomId: visibleRoom,
        senderId: seed.author.userId,
        body: CHANGE_REQUEST_TEST_BODY,
      });
      const path = `/api/messages/${id}/change-requests`;
      const created = await request(seed.owner.token, { kind: "edit" }, path);
      expect(created.status).toBe(422);
      expect(await created.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "お知らせ専用チャンネルの投稿に依頼できます",
        fields: [],
      });
      for (const token of [seed.author.token, seed.owner.token]) {
        const listed = await apiRequest("GET", path, { token });
        expect(listed.status).toBe(403);
        expect(await listed.json()).not.toHaveProperty("items");
      }
      if (visibleRoom === dmRoom) {
        const hidden = await apiRequest("GET", path, {
          token: seed.reader.token,
        });
        expect(hidden.status).toBe(404);
      }
    }
  });

  it.each([
    [
      () => markDeleted(postId, seed.author.userId),
      "このメッセージはすでに削除されています",
    ],
    [
      () => deactivateDepartment(seed.department.id),
      "部署が無効のため、このチャンネルは読み取り専用です",
    ],
  ] as const)(
    "#481 7-2 AC-9: 読み取り専用の対象には依頼できない",
    async (setup, message) => {
      await setup();
      const response = await request(seed.owner.token, { kind: "edit" });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "CONFLICT",
        message,
      });
    },
  );

  it("#481 7-2 AC-6: 作成と閲覧の拒否で対象と理由の区分だけを監査に残す", async () => {
    const lines: string[] = [];
    const logs = vi
      .spyOn(console, "log")
      .mockImplementation((line: unknown) => {
        if (typeof line === "string") lines.push(line);
      });
    try {
      const reason = CHANGE_REQUEST_TEST_REASON;
      const own = await request(seed.author.token, { kind: "edit", reason });
      const admin = await request(seed.admin.token, { kind: "delete", reason });
      const general = await request(seed.reader.token, {
        kind: "edit",
        reason,
      });
      const view = await apiRequest("GET", details(), {
        token: seed.reader.token,
      });
      for (const [response, message] of [
        [own, "自分の投稿には依頼できません"],
        [admin, "削除は直接できます"],
        [general, "この操作を行う権限がありません"],
        [view, "依頼の内容を見る権限がありません"],
      ] as const) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: "FORBIDDEN",
          message,
        });
      }
      const failures = failureAuditLines(lines);
      for (const [userId, body, target, reason] of [
        [
          seed.author.userId,
          "message_change_request.create",
          postId,
          "not_author",
        ],
        [
          seed.admin.userId,
          "message_change_request.create",
          postId,
          "admin_can_delete",
        ],
        [
          seed.reader.userId,
          "perm.announcement.edit_delete",
          `department:${seed.department.id}`,
          "forbidden",
        ],
        [
          seed.reader.userId,
          "message_change_request.view",
          postId,
          "not_request_audience",
        ],
      ]) {
        expect(failures).toContainEqual(
          expect.objectContaining({
            trace_id: expect.any(String),
            user_id: userId,
            body,
            attributes: expect.objectContaining({
              target,
              reason,
              result: "failure",
            }),
          }),
        );
      }
      expect(JSON.stringify(failures)).not.toContain(reason);
    } finally {
      logs.mockRestore();
    }
  });

  it("#481 7-2 AC-9: 未参加で再認証していないオーナーが削除を依頼できる", async () => {
    const response = await request(seed.owner.token, {
      kind: "delete",
      reason: CHANGE_REQUEST_TEST_REASON,
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      id: expect.any(String),
      messageId: postId,
      kind: "delete",
      status: "pending",
      createdAt: expect.any(String),
    });
  });

  it("#481 7-2 AC-6: 依頼の取り消しはなく、不正な送信元では作成できない", async () => {
    const forged = await apiRequest("POST", details(), {
      token: seed.owner.token,
      origin: "https://invalid.example",
      body: { kind: "edit" },
    });
    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    for (const method of ["DELETE", "PATCH"]) {
      expect(
        (
          await apiRequest(method, `${details()}/${newUlid()}`, {
            token: seed.owner.token,
          })
        ).status,
      ).toBe(404);
    }
  });

  it("#481 AC-3: カーソルの形が正しくても依頼の種類が不正なら422", async () => {
    const cursor = encodeCursor({ v: "void", id: newUlid() });
    const response = await apiRequest("GET", `${marks()}?cursor=${cursor}`, {
      token: seed.author.token,
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: ["cursor"],
    });
  });

  it("#481 7-2 AC-6: 理由の前後の空白を除き、記号を入力された文字のまま返す", async () => {
    const reason = "'掲示案'; 改訂 -- 次回に差し替え";
    expect(
      (
        await request(seed.owner.token, {
          kind: "edit",
          reason: `  ${reason}\n`,
        })
      ).status,
    ).toBe(201);
    const response = await apiRequest("GET", details(), {
      token: seed.author.token,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [{ reason, requestedBy: { id: seed.owner.userId } }],
    });
  });

  it("#481 7-2 AC-6: 全体管理者は編集の依頼ができ、削除の依頼は拒否される", async () => {
    expect((await request(seed.admin.token, { kind: "edit" })).status).toBe(
      201,
    );
    expect((await request(seed.admin.token, { kind: "delete" })).status).toBe(
      403,
    );
  });

  it.each([
    ["一般の社員", "reader", 403],
    ["投稿者本人", "author", 403],
  ] as const)(
    "#481 7-2 AC-6: %s の依頼を拒否する",
    async (_label, role, expected) => {
      const response = await request(seed[role].token, { kind: "edit" });
      expect(response.status).toBe(expected);
    },
  );

  it.each([
    [{}, ["kind"]],
    [{ kind: "other", reason: 0 }, ["kind", "reason"]],
    [{ kind: "edit", reason: "あ".repeat(501) }, ["reason"]],
    [{ kind: "edit", reason: "前\0後" }, ["reason"]],
    [{ kind: "edit", extra: false }, [""]],
    [[], [""]],
  ])(
    "#481 7-2 AC-6: 投稿を確認する前に不正な本文 %j を拒否する",
    async (body, fields) => {
      const response = await request(
        seed.owner.token,
        body,
        "/api/messages/not-found/change-requests",
      );
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields,
      });
    },
  );

  it("#481 7-2 AC-6: 同時に同じ種類を依頼すると一方だけ登録する", async () => {
    const body = { kind: "edit", reason: " \t " };
    const responses = await Promise.all([
      request(seed.owner.token, body),
      request(seed.admin.token, body),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    const detail = await apiRequest("GET", details(), {
      token: seed.author.token,
    });
    expect(detail.status).toBe(200);
    expect(await detail.json()).toEqual({
      items: [expect.objectContaining({ kind: "edit", reason: null })],
    });
  });

  it("#481 AC-3: 投稿者の印には投稿と種類だけを返し、一般社員には出さない", async () => {
    expect(
      (
        await request(seed.owner.token, {
          kind: "edit",
          reason: CHANGE_REQUEST_TEST_REASON,
        })
      ).status,
    ).toBe(201);

    const author = await apiRequest("GET", marks(), {
      token: seed.author.token,
    });
    expect(author.status).toBe(200);
    expect(await author.json()).toEqual({
      items: [{ messageId: postId, kind: "edit" }],
      nextCursor: null,
    });
    const reader = await apiRequest("GET", marks(), {
      token: seed.reader.token,
    });
    expect(reader.status).toBe(200);
    expect(await reader.json()).toEqual({ items: [], nextCursor: null });
    expect(
      (await apiRequest("GET", details(), { token: seed.reader.token })).status,
    ).toBe(403);
  });

  it("#481 AC-3: 通常のチャンネルに要約の項目はなく、未認証の閲覧を拒否する", async () => {
    const normalRoom = await apiRequest(
      "GET",
      marks(seed.department.dedicatedChannelId),
      {
        token: seed.admin.token,
      },
    );
    expect(normalRoom.status).toBe(200);
    expect(await normalRoom.json()).toEqual({ items: [], nextCursor: null });
    expect((await apiRequest("GET", marks())).status).toBe(401);
    expect((await apiRequest("GET", details())).status).toBe(401);
  });

  it("#481 3-4 AC-4: 返信への依頼を投稿者だけに届け、親の投稿を移動先にする", async () => {
    const reply = await insertMessage({
      roomId: roomId(),
      senderId: seed.author.userId,
      parentMessageId: postId,
      body: CHANGE_REQUEST_TEST_BODY,
    });
    expect(
      (
        await request(
          seed.owner.token,
          { kind: "delete" },
          `/api/messages/${reply}/change-requests`,
        )
      ).status,
    ).toBe(201);

    const author = await apiRequest("GET", "/api/me/notifications", {
      token: seed.author.token,
    });
    expect(author.status).toBe(200);
    expect(await author.json()).toMatchObject({
      items: [
        {
          kind: "message_change.delete_requested",
          roomId: roomId(),
          messageId: reply,
          targetId: postId,
        },
      ],
    });
    for (const { token } of [seed.owner, seed.reader]) {
      const other = await apiRequest("GET", "/api/me/notifications", { token });
      expect(other.status).toBe(200);
      expect(await other.json()).toMatchObject({ items: [] });
    }
  });

  it.each(["edit", "ownDelete", "directDelete"] as const)(
    "#481 AC-2: %s の監査に、その操作で対応した依頼 ID が出る",
    async (operation) => {
      const ids = [];
      for (const kind of ["edit", "delete"]) {
        const response = await request(seed.owner.token, {
          kind,
          reason: CHANGE_REQUEST_TEST_REASON,
        });
        expect(response.status).toBe(201);
        const data = await response.json<{ id: string }>();
        ids.push(data.id);
      }
      const ownToken = await newSessionFor(seed.author.userId, 0);
      const adminToken = await newSessionFor(seed.admin.userId, 0);
      const operations = {
        edit: {
          action: "message.edit",
          status: 200,
          run: () =>
            editMessage(
              postId,
              { body: `${CHANGE_REQUEST_TEST_BODY} 編集後` },
              ownToken,
            ),
        },
        ownDelete: {
          action: "message.delete",
          status: 204,
          run: () => deleteMessage(postId, ownToken),
        },
        directDelete: {
          action: "announcement.message_delete",
          status: 204,
          run: () =>
            deleteAnnouncement(postId, adminToken, {
              reason: "直接削除のテスト理由",
            }),
        },
      };
      const picked = operations[operation];
      expect((await picked.run()).status).toBe(picked.status);
      const list = await apiRequest("GET", details(), {
        token: seed.owner.token,
      });
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual({ items: [] });
      const authorMarks = await apiRequest("GET", marks(), { token: ownToken });
      expect(await authorMarks.json()).toEqual({ items: [], nextCursor: null });

      const audit = await apiRequest("POST", "/api/admin/audit-logs/search", {
        token: adminToken,
        body: { targetType: "message", targetId: postId },
      });
      expect(audit.status).toBe(200);
      const result = await audit.json<{ items: object[] }>();
      expect(result.items).toHaveLength(3);
      expect(result.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "message_change_request.edit_requested",
            changeRequestId: ids[0],
          }),
          expect.objectContaining({
            action: "message_change_request.delete_requested",
            changeRequestId: ids[1],
          }),
          expect.objectContaining({
            action: picked.action,
            resolvedChangeRequestIds: [...ids].sort(),
          }),
        ]),
      );
      expect(JSON.stringify(result)).not.toContain(CHANGE_REQUEST_TEST_REASON);
      expect(JSON.stringify(result)).not.toContain("直接削除のテスト理由");
    },
  );
});
