import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachmentDeletion,
  cleanupAnnouncementChangeRequests,
  EMERGENCY_DELETION_TEST_REASON,
  moderationSearchDocuments,
  seedAnnouncementChangeRequests,
  seedModeratedAttachment,
} from "../../test/announcement-moderation-fixtures";
import { API_ORIGIN, apiRequest } from "../../test/api-request";
import { SESSION_COOKIE, TEST_IP } from "../../test/auth-fixtures";
import { makeOwner } from "../../test/department-fixtures";
import { insertDm } from "../../test/dm-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  deleteMessage,
  failureAuditLines,
  newSessionFor,
} from "../../test/message-modify-fixtures";
import { app } from "../index";
import { newUlid } from "../lib/ulid";
import { encodeCursor } from "../lib/cursor";

const REQUESTS = "/api/emergency-deletion-requests";
const REASON = EMERGENCY_DELETION_TEST_REASON;
const BODY = "[UNIT_TEST_482] お知らせの投稿";

let seed: Awaited<ReturnType<typeof seedAnnouncementChangeRequests>>;
let postId: string;

beforeEach(async () => {
  seed = await seedAnnouncementChangeRequests();
  postId = await insertMessage({
    roomId: seed.department.announcementChannelId,
    senderId: seed.author.userId,
    body: BODY,
  });
});

afterEach(async () => {
  const table = await env.DB.prepare(
    "SELECT 1 FROM sqlite_schema WHERE name = 'emergency_deletion_requests' AND type = 'table'",
  ).first();
  try {
    await env.DB.batch([
      ...(table === null
        ? []
        : [
            env.DB.prepare(
              "DELETE FROM emergency_deletion_requests WHERE reason = ? OR requested_by = ?",
            ).bind(REASON, seed.owner.userId),
          ]),
      env.DB.prepare(
        "DELETE FROM notifications WHERE user_id IN (?, ?) AND kind IN ('emergency_deletion.submitted', 'emergency_deletion.cancelled', 'emergency_deletion.approved', 'emergency_deletion.rejected')",
      ).bind(seed.admin.userId, seed.owner.userId),
      env.DB.prepare(
        "DELETE FROM audit_logs WHERE actor_id IN (?, ?) AND action IN ('emergency_deletion_request.create', 'emergency_deletion_request.cancel', 'emergency_deletion_request.approve', 'emergency_deletion_request.reject')",
      ).bind(seed.owner.userId, seed.admin.userId),
    ]);
  } finally {
    await cleanupAnnouncementChangeRequests();
  }
});

function request(
  token: string | null,
  messageId = postId,
  body: unknown = { reason: REASON },
) {
  return apiRequest(
    "POST",
    `/api/messages/${messageId}/emergency-deletion-requests`,
    { token, body },
  );
}

function list(token: string, query = "") {
  return apiRequest("GET", `${REQUESTS}${query}`, { token });
}

function cancel(token: string, id: string) {
  return apiRequest("POST", `${REQUESTS}/${id}/cancel`, { token });
}

function decide(
  operation: "approve" | "reject",
  token: string | null,
  id: string,
  body?: unknown,
  origin?: string,
) {
  return apiRequest("POST", `${REQUESTS}/${id}/${operation}`, {
    token,
    body,
    ...(origin === undefined ? {} : { origin }),
  });
}

function rejectWithContentType(
  token: string,
  id: string,
  contentType: string,
  body: string,
) {
  return app.request(
    `${REQUESTS}/${id}/reject`,
    {
      method: "POST",
      headers: {
        Origin: API_ORIGIN,
        Cookie: `${SESSION_COOKIE}=${token}`,
        "CF-Connecting-IP": TEST_IP,
        "Content-Type": contentType,
      },
      body,
    },
    env,
  );
}

function marks(token: string) {
  return apiRequest(
    "GET",
    `/api/rooms/${seed.department.announcementChannelId}/change-request-marks`,
    { token },
  );
}

async function transferAdminToOwner() {
  await env.DB.prepare(
    "UPDATE user_role_assignments SET user_id = ? WHERE user_id = ? AND scope_type = 'company'",
  )
    .bind(seed.owner.userId, seed.admin.userId)
    .run();
}

async function createPending(messageId = postId) {
  const response = await request(seed.owner.token, messageId);
  expect(response.status).toBe(201);
  const body = await response.json<{ id: string }>();
  expect(body).toEqual({
    id: expect.any(String),
    messageId,
    status: "pending",
    createdAt: expect.any(String),
  });
  return body.id;
}

describe("#482 緊急削除の申請の API", () => {
  it.each(["短いID", "01JTE2E000000000004820000I", "a".repeat(65)])(
    "#482 7-2 AC-7: ULID でない messageId の絞り込みは 422（%s）",
    async (messageId) => {
      const response = await list(
        seed.owner.token,
        `?messageId=${encodeURIComponent(messageId)}`,
      );
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ fields: ["messageId"] });
    },
  );

  it("#482 7-2 AC-7・AC-9: 未参加のオーナーが投稿と返信に申請でき、理由は作成応答に出ない", async () => {
    const replyId = await insertMessage({
      roomId: seed.department.announcementChannelId,
      senderId: seed.author.userId,
      parentMessageId: postId,
      body: BODY,
    });
    const parentRequest = await createPending();
    const replyRequest = await createPending(replyId);
    expect(replyRequest).not.toBe(parentRequest);
    const response = await list(seed.admin.token, `?messageId=${replyId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [
        {
          id: replyRequest,
          reason: REASON,
          requestedBy: { id: seed.owner.userId },
          message: {
            id: replyId,
            parentMessageId: postId,
            channelId: seed.department.announcementChannelId,
            channelName: expect.any(String),
            body: BODY,
            deleted: false,
          },
        },
      ],
      nextCursor: null,
    });
  });

  it("#482 7-2 AC-7: 作成を許可する利用者と投稿を制限する", async () => {
    for (const [token, message] of [
      [seed.admin.token, "全体管理者は直接削除できます"],
      [seed.reader.token, "この操作を行う権限がありません"],
      [seed.author.token, "自分の投稿には申請できません"],
    ] as const) {
      const result = await request(token);
      expect(result.status).toBe(403);
      expect(await result.json()).toMatchObject({ code: "FORBIDDEN", message });
    }
    expect((await request(null)).status).toBe(401);
    const missing = await request(seed.owner.token, "missing");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      code: "NOT_FOUND",
      message: "チャンネルが見つかりません",
    });
    const ordinaryPost = await insertMessage({
      roomId: seed.department.dedicatedChannelId,
      senderId: seed.author.userId,
      body: BODY,
    });
    const ordinary = await request(seed.owner.token, ordinaryPost);
    expect(ordinary.status).toBe(422);
    expect(await ordinary.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "お知らせ専用チャンネルの投稿に申請できます",
      fields: [],
    });
    const foreignOrigin = await apiRequest(
      "POST",
      `/api/messages/${postId}/emergency-deletion-requests`,
      {
        token: seed.owner.token,
        origin: "https://invalid.example",
        body: { reason: REASON },
      },
    );
    expect(foreignOrigin.status).toBe(403);
  });

  it("#482 7-2 AC-7: 見えない投稿と対象外のDMを分け、全体管理者の兼務を拒否する", async () => {
    const room = await insertDm(seed.owner.userId, seed.author.userId);
    const messageId = await insertMessage({
      roomId: room,
      senderId: seed.author.userId,
      body: BODY,
    });
    expect((await request(seed.reader.token, messageId)).status).toBe(404);
    expect((await request(seed.owner.token, messageId)).status).toBe(422);
    await transferAdminToOwner();
    const response = await request(seed.owner.token);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      message: "全体管理者は直接削除できます",
    });
  });

  it.each([
    {},
    { reason: "  " },
    { reason: "字".repeat(501) },
    { reason: "理由\u0000" },
  ])(
    "#482 7-2 AC-7: 存在しない投稿でも先に理由を検証する（%j）",
    async (body) => {
      const response = await request(seed.owner.token, "missing", body);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ fields: ["reason"] });
    },
  );

  it("#482 7-2 AC-7: 理由は前後の空白を除いて500文字まで保存し、余分な項目を拒否する", async () => {
    expect(
      (await request(seed.owner.token, postId, { reason: REASON, extra: true }))
        .status,
    ).toBe(422);
    const reason = "字".repeat(500);
    expect(
      (await request(seed.owner.token, postId, { reason: ` ${reason} ` }))
        .status,
    ).toBe(201);
    expect(await (await list(seed.owner.token)).json()).toMatchObject({
      items: [{ reason }],
    });
  });

  it("#482 7-2 AC-7: 申請中は1件だけで、オーナーを外れた本人の取消後は再申請できる", async () => {
    const results = await Promise.all([
      request(seed.owner.token),
      request(seed.owner.token),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    const response = results.find(({ status }) => status === 201);
    if (!response) throw new Error("申請の成功応答がありません");
    const { id } = await response.json<{ id: string }>();
    expect(
      await results.find(({ status }) => status === 409)?.json(),
    ).toMatchObject({ code: "CONFLICT", message: "すでに申請中です" });
    const forbidden = await cancel(seed.admin.token, id);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      code: "FORBIDDEN",
      message: "自分の申請だけ取り消せます",
    });
    const missing = await cancel(seed.owner.token, newUlid());
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      code: "NOT_FOUND",
      message: "申請が見つかりません",
    });
    await env.DB.prepare("DELETE FROM user_role_assignments WHERE user_id = ?")
      .bind(seed.owner.userId)
      .run();
    const cancelled = await cancel(seed.owner.token, id);
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual({ id, status: "cancelled" });
    const closed = await cancel(seed.owner.token, id);
    expect(closed.status).toBe(409);
    expect(await closed.json()).toMatchObject({
      code: "CONFLICT",
      message: "この申請はすでに処理されています",
    });
    expect(
      await (await list(seed.owner.token, "?status=cancelled")).json(),
    ).toMatchObject({ items: [{ id, closedAt: expect.any(String) }] });
    const newOwnerId = seed.reader.userId;
    await makeOwner(newOwnerId, seed.department.id);
    expect((await request(seed.reader.token)).status).toBe(201);
  });

  it("#482 7-2 AC-7: 作成・取消の拒否を投稿と理由区分だけで監査する", async () => {
    const id = await createPending();
    const lines: string[] = [];
    const logger = vi
      .spyOn(console, "log")
      .mockImplementation((line: unknown) => {
        if (typeof line === "string") lines.push(line);
      });
    try {
      await request(seed.author.token);
      await request(seed.admin.token);
      await cancel(seed.admin.token, id);
      expect(failureAuditLines(lines)).toEqual(
        [
          ["create", "not_author", seed.author.userId],
          ["create", "admin_can_delete", seed.admin.userId],
          ["cancel", "not_requester", seed.admin.userId],
        ].map(([action, reason, userId]) =>
          expect.objectContaining({
            body: `emergency_deletion_request.${action}`,
            user_id: userId,
            attributes: expect.objectContaining({
              target: postId,
              reason,
              result: "failure",
            }),
          }),
        ),
      );
      expect(lines.join("\n")).not.toContain(REASON);
    } finally {
      logger.mockRestore();
    }
  });

  it("#482 7-2 AC-7: 印を見られる投稿者にも理由と申請者は返さない", async () => {
    const id = await createPending();
    for (const token of [
      seed.owner.token,
      seed.admin.token,
      seed.author.token,
    ]) {
      expect(await (await marks(token)).json()).toEqual({
        items: [{ messageId: postId, kind: "emergency_deletion" }],
        nextCursor: null,
      });
    }
    for (const token of [seed.author.token, seed.reader.token]) {
      expect(await (await list(token)).json()).toEqual({
        items: [],
        nextCursor: null,
      });
    }
    expect(await (await marks(seed.reader.token)).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await (await list(seed.owner.token)).json()).toMatchObject({
      items: [{ id, reason: REASON }],
    });
  });

  it("#482 7-2 AC-7: 投稿者による削除で申請が無効になり、一覧からも削除済み本文を返さない", async () => {
    const id = await createPending();
    const token = await newSessionFor(seed.author.userId, 0);
    expect((await deleteMessage(postId, token)).status).toBe(204);
    expect((await cancel(seed.owner.token, id)).status).toBe(409);
    expect((await request(seed.owner.token)).status).toBe(409);
    for (const token of [seed.owner.token, seed.admin.token]) {
      expect(await (await list(token, "?status=void")).json()).toMatchObject({
        items: [
          {
            id,
            status: "void",
            closedAt: expect.any(String),
            message: { body: null, deleted: true },
          },
        ],
      });
      expect(await (await marks(token)).json()).toEqual({
        items: [],
        nextCursor: null,
      });
    }
  });

  it("#482 3-4 AC-4: 申請と取消の通知の一覧と既読の応答に申請や投稿のIDが出ない", async () => {
    const id = await createPending();
    expect((await cancel(seed.owner.token, id)).status).toBe(200);
    const notifications = "/api/me/notifications";
    const response = await apiRequest("GET", notifications, {
      token: seed.admin.token,
    });
    const { items } = await response.json<{
      items: { id: string; kind: string }[];
    }>();
    const sent = items.filter(({ kind }) =>
      kind.startsWith("emergency_deletion."),
    );
    expect(sent.map(({ kind }) => kind).sort()).toEqual([
      "emergency_deletion.cancelled",
      "emergency_deletion.submitted",
    ]);
    for (const item of sent) {
      expect(item).toMatchObject({
        roomId: null,
        messageId: null,
        targetId: null,
      });
      const read = await apiRequest(
        "POST",
        `${notifications}/${item.id}/read`,
        { token: seed.admin.token },
      );
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({
        roomId: null,
        messageId: null,
        targetId: null,
      });
    }
  });

  it("#482 3-4 AC-4: 申請後に全体管理者になった本人には取消を通知しない", async () => {
    const id = await createPending();
    await transferAdminToOwner();
    expect((await cancel(seed.owner.token, id)).status).toBe(200);
    const response = await apiRequest("GET", "/api/me/notifications", {
      token: seed.owner.token,
    });
    expect(await response.json()).toMatchObject({ items: [] });
  });

  it("#482 AC-1: 監査の記録には申請IDがあり、公開応答には投稿のIDだけを出す", async () => {
    const id = await createPending();
    expect((await cancel(seed.owner.token, id)).status).toBe(200);
    const { results } = await env.DB.prepare(
      "SELECT action, detail FROM audit_logs WHERE target_id = ? AND action IN ('emergency_deletion_request.create', 'emergency_deletion_request.cancel') ORDER BY action",
    )
      .bind(postId)
      .all<{ action: string; detail: string }>();
    expect(results.map(({ action }) => action)).toEqual([
      "emergency_deletion_request.cancel",
      "emergency_deletion_request.create",
    ]);
    for (const record of results) {
      expect(JSON.parse(record.detail)).toMatchObject({
        requestId: id,
        roomId: seed.department.announcementChannelId,
      });
      expect(record.detail).not.toContain(REASON);
    }
    const response = await apiRequest("POST", "/api/admin/audit-logs/search", {
      token: await newSessionFor(seed.admin.userId, 0),
      body: { targetType: "message", targetId: postId },
    });
    expect(response.status).toBe(200);
    const result = await response.json<{ items: object[] }>();
    expect(result.items).toHaveLength(2);
    expect(JSON.stringify(result)).toContain(postId);
    expect(JSON.stringify(result)).not.toContain(id);
    expect(JSON.stringify(result)).not.toContain(REASON);
  });

  it("#482 7-2 AC-7: 同じ作成日時の申請をID降順でページ送りし、別の状態は含めない", async () => {
    for (const query of [
      "?limit=101",
      "?status=example",
      "?cursor=example",
      "?other=example",
    ])
      expect((await list(seed.owner.token, query)).status).toBe(422);
    const now = "2026-12-09T00:00:00.000Z";
    const ids = Array.from({ length: 21 }, () => newUlid())
      .sort()
      .reverse();
    await env.DB.batch(
      ids.map((id) =>
        env.DB.prepare(
          `INSERT INTO emergency_deletion_requests
      (id, message_id, requested_by, reason, status, created_at, closed_at)
      VALUES (?, ?, ?, ?, 'cancelled', ?, ?)`,
        ).bind(id, postId, seed.owner.userId, REASON, now, now),
      ),
    );
    await createPending();
    const page = await (
      await list(seed.owner.token, "?status=cancelled")
    ).json<{ items: { id: string }[]; nextCursor: string | null }>();
    expect(page.items.map(({ id }) => id)).toEqual(ids.slice(0, 20));
    if (page.nextCursor === null)
      throw new Error("次のページのカーソルがありません");
    const last = await (
      await list(
        seed.owner.token,
        `?status=cancelled&cursor=${page.nextCursor}`,
      )
    ).json<{ items: { id: string }[]; nextCursor: string | null }>();
    expect(last.items.map(({ id }) => id)).toEqual(ids.slice(20));
    expect(last.nextCursor).toBeNull();
  });
});

describe("#482 緊急削除の決裁と本人用の一覧", () => {
  it.each(["author", "admin"] as const)(
    "#482 AC-2: 承認と %s の削除が競合しても確定するのは一方だけ",
    async (actor) => {
      const id = await createPending();
      const token = await newSessionFor(seed.admin.userId, 0);
      const authorToken =
        actor === "author" ? await newSessionFor(seed.author.userId, 0) : null;
      const approval = decide("approve", token, id);
      const deletion =
        actor === "author"
          ? deleteMessage(postId, authorToken)
          : apiRequest("DELETE", `/api/messages/${postId}`, {
              token,
              body: { reason: "[UNIT_TEST_482] 直接削除の理由" },
            });
      const [approved, removed] = await Promise.all([approval, deletion]);
      expect([approved.status, removed.status]).toEqual(
        approved.ok ? [200, 409] : [409, 204],
      );
      const saved = await env.DB.prepare(
        "SELECT status FROM emergency_deletion_requests WHERE id = ?",
      )
        .bind(id)
        .first();
      expect(saved).toEqual({ status: approved.ok ? "approved" : "void" });
      const message = await env.DB.prepare(
        "SELECT deleted_by FROM messages WHERE id = ?",
      )
        .bind(postId)
        .first();
      expect(message).toEqual({
        deleted_by:
          approved.ok || actor === "admin"
            ? seed.admin.userId
            : seed.author.userId,
      });
      const result = await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND kind = 'emergency_deletion.approved'",
      )
        .bind(seed.owner.userId)
        .first("count");
      expect(result).toBe(approved.ok ? 1 : 0);
    },
  );

  it("#482 AC-2: 決裁の一覧は今の全体管理者だけに返し、本人用は本人に絞る", async () => {
    const id = await createPending();
    const review = await list(seed.admin.token, "?scope=review");
    expect(review.status).toBe(200);
    expect(await review.json()).toMatchObject({
      scope: "review",
      items: [{ id, reason: REASON, decidedBy: null }],
    });
    for (const token of [
      seed.owner.token,
      seed.author.token,
      seed.reader.token,
    ]) {
      for (const status of ["pending", "cancelled"]) {
        const denied = await list(token, `?scope=review&status=${status}`);
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ code: "FORBIDDEN" });
      }
    }
    expect(await (await list(seed.admin.token, "?scope=mine")).json()).toEqual({
      scope: "mine",
      items: [],
      nextCursor: null,
    });
    await env.DB.prepare(
      "DELETE FROM user_role_assignments WHERE user_id = ? AND scope_type = 'department'",
    )
      .bind(seed.owner.userId)
      .run();
    expect(
      await (await list(seed.owner.token, "?scope=mine")).json(),
    ).toMatchObject({ scope: "mine", items: [{ id }] });
  });

  it("#482 AC-2: 決裁用の拒否を申請の情報を含めずに監査する", async () => {
    await createPending();
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((value) => {
      lines.push(String(value));
    });
    try {
      const response = await list(seed.owner.token, "?scope=review");
      expect(await response.json()).toMatchObject({
        code: "FORBIDDEN",
        message: "緊急削除の申請を決裁する権限がありません",
      });
      expect(failureAuditLines(lines)).toEqual([
        expect.objectContaining({
          body: "emergency_deletion_request.review",
          user_id: seed.owner.userId,
          attributes: expect.objectContaining({
            result: "failure",
            target: "company",
            reason: "not_global_admin",
          }),
        }),
      ]);
      expect(lines.join("\n")).not.toContain(REASON);
    } finally {
      log.mockRestore();
    }
  });

  it("#482 AC-2: 未指定の応答を保ち、scope と messageId の併用を拒否する", async () => {
    const legacy = await list(seed.admin.token);
    expect(await legacy.json()).toEqual({ items: [], nextCursor: null });
    for (const query of ["?scope=default", `?scope=mine&messageId=${postId}`]) {
      const invalid = await list(seed.owner.token, query);
      expect(invalid.status).toBe(422);
      expect(await invalid.json()).toMatchObject({ fields: ["scope"] });
    }
    const cursor = encodeCursor({ v: "test_482_not_a_date", id: newUlid() });
    const invalid = await list(
      seed.owner.token,
      `?scope=mine&cursor=${cursor}`,
    );
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ fields: ["cursor"] });
  });

  it.each(["deleted", "archived", "inactive", "normal"] as const)(
    "#482 AC-2: 承認前に投稿と部屋の状態を再認証より先に確認する（%s）",
    async (condition) => {
      const id = await createPending();
      const date = new Date().toISOString();
      if (condition === "deleted") {
        await env.DB.prepare(
          "UPDATE messages SET deleted_at = ?, deleted_by = ? WHERE id = ?",
        )
          .bind(date, seed.author.userId, postId)
          .run();
      } else if (condition === "archived") {
        await env.DB.prepare(
          "UPDATE channels SET deleted_at = ? WHERE room_id = ?",
        )
          .bind(date, seed.department.announcementChannelId)
          .run();
      } else if (condition === "inactive") {
        await env.DB.prepare(
          "UPDATE departments SET is_active = 0 WHERE id = ?",
        )
          .bind(seed.department.id)
          .run();
      } else {
        await env.DB.prepare(
          "UPDATE channels SET purpose = 'normal' WHERE room_id = ?",
        )
          .bind(seed.department.announcementChannelId)
          .run();
      }
      const result = await decide("approve", seed.admin.token, id);
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({
        code: "CONFLICT",
        message:
          condition === "deleted"
            ? "投稿がすでに削除されているため承認できません"
            : "このチャンネルの投稿は承認できません",
      });
      const token = await newSessionFor(seed.admin.userId, 0);
      expect((await decide("reject", token, id, {})).status).toBe(200);
    },
  );

  it.each(["approve", "reject"] as const)(
    "#482 AC-2: %s は入力と全体管理者の資格を確認し、再認証を最後に求める",
    async (operation) => {
      const id = await createPending();
      const body = operation === "reject" ? {} : undefined;
      expect((await decide(operation, null, id, body)).status).toBe(401);
      const otherOrigin = await decide(
        operation,
        seed.admin.token,
        id,
        body,
        "https://example.com",
      );
      expect(otherOrigin.status).toBe(403);
      expect(await otherOrigin.json()).toMatchObject({
        code: "FORBIDDEN_ORIGIN",
      });
      const missingId = newUlid();
      for (const token of [seed.owner.token, seed.reader.token]) {
        for (const candidate of [id, missingId]) {
          const denied = await decide(operation, token, candidate, body);
          expect(denied.status).toBe(403);
          expect(await denied.json()).toMatchObject({ code: "FORBIDDEN" });
        }
      }
      for (const candidate of [missingId, "異なる形式"]) {
        const missing = await decide(
          operation,
          seed.admin.token,
          encodeURIComponent(candidate),
          body,
        );
        expect(missing.status).toBe(404);
      }
      const reauth = await decide(operation, seed.admin.token, id, body);
      expect(reauth.status).toBe(403);
      expect(await reauth.json()).toMatchObject({ code: "REAUTH_REQUIRED" });
      expect(await (await list(seed.owner.token)).json()).toMatchObject({
        items: [{ id, status: "pending" }],
      });
      expect((await cancel(seed.owner.token, id)).status).toBe(200);
      expect((await decide(operation, seed.admin.token, id, body)).status).toBe(
        409,
      );
    },
  );

  it("#482 AC-2: 一覧を GET、決裁を POST のパスに限定し、決裁の申請IDを検証する", async () => {
    const id = await createPending();
    const token = await newSessionFor(seed.admin.userId, 0);
    const page = await list(token, "?scope=review");
    expect(page.status).toBe(200);
    expect(page.headers.get("Cache-Control")).toBe("no-store");
    expect(await page.json()).toMatchObject({
      scope: "review",
      items: [{ id, status: "pending" }],
      nextCursor: null,
    });
    expect((await apiRequest("POST", REQUESTS, { token })).status).toBe(404);

    for (const operation of ["approve", "reject"] as const) {
      expect(
        (await apiRequest("GET", `${REQUESTS}/${id}/${operation}`, { token }))
          .status,
      ).toBe(404);
      const body = operation === "reject" ? {} : undefined;
      for (const candidate of ["a", "a".repeat(64)])
        expect((await decide(operation, token, candidate, body)).status).toBe(
          404,
        );
      const invalid = await decide(operation, token, "a".repeat(65), body);
      expect(invalid.status).toBe(422);
      expect(await invalid.json()).toEqual({
        code: "VALIDATION_ERROR",
        message: "入力内容を確かめてください",
        fields: ["requestId"],
      });
    }
  });

  it.each([
    "application/vnd.example+json;charset=UTF-8",
    "Application/JSON; charset=UTF-8; profile=example",
  ])(
    "#482 AC-2: %s の JSON 本文で却下理由を受け付ける",
    async (contentType) => {
      const id = await createPending();
      const token = await newSessionFor(seed.admin.userId, 0);
      const response = await rejectWithContentType(
        token,
        id,
        contentType,
        JSON.stringify({ reason: REASON }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.json()).toEqual({
        id,
        status: "rejected",
        decidedBy: seed.admin.userId,
        decidedAt: expect.any(String),
      });
      const page = await list(seed.owner.token, "?scope=mine&status=rejected");
      expect(await page.json()).toMatchObject({
        items: [{ id, rejectReason: REASON }],
      });
    },
  );

  it.each([
    ["x-application/json", "{}"],
    ["application/json-extra", "{}"],
    ["application/example1+json", "{}"],
    ["application/json;example_name=value", "{}"],
    ["application/json; charset=", "{}"],
    ["application/json", "{"],
  ])(
    "#482 AC-2: %s のメディア型または本文が不正なら却下せず 422 を返す（%#）",
    async (contentType, body) => {
      const id = await createPending();
      const token = await newSessionFor(seed.admin.userId, 0);
      const response = await rejectWithContentType(
        token,
        id,
        contentType,
        body,
      );
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        code: "VALIDATION_ERROR",
        message: "入力内容を確かめてください",
        fields: [],
      });
      const page = await list(seed.owner.token, "?scope=mine");
      expect(await page.json()).toMatchObject({
        items: [{ id, status: "pending" }],
      });
    },
  );

  it.each([
    [undefined, []],
    [{ reason: "字".repeat(501) }, ["reason"]],
    [{ reason: "\0" }, ["reason"]],
    [{ reason: 5 }, ["reason"]],
    [{ extraneous: true }, ["reason"]],
  ])(
    "#482 7-2 AC-7: 不正な却下の本文は認可や存在の判定より先に拒否する（%#）",
    async (body, fields) => {
      const response = await decide(
        "reject",
        seed.owner.token,
        newUlid(),
        body,
      );
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields,
      });
    },
  );

  it.each([undefined, "   ", "字".repeat(500)])(
    "#482 7-2 AC-7: 却下理由を本人に返す（%#）",
    async (reason) => {
      const reply = await insertMessage({
        roomId: seed.department.announcementChannelId,
        senderId: seed.author.userId,
        parentMessageId: postId,
        body: BODY,
      });
      const id = await createPending(reply);
      const token = await newSessionFor(seed.admin.userId, 0);
      const response = await decide(
        "reject",
        token,
        id,
        reason === undefined ? {} : { reason },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        id,
        status: "rejected",
        decidedBy: seed.admin.userId,
        decidedAt: expect.any(String),
      });
      const page = await list(seed.owner.token, "?scope=mine&status=rejected");
      expect(await page.json()).toMatchObject({
        scope: "mine",
        items: [
          {
            id,
            reason: REASON,
            rejectReason: reason?.trim() || null,
            decidedBy: { id: seed.admin.userId },
            decidedAt: expect.any(String),
            message: { parentMessageId: postId },
          },
        ],
      });
      const notifications = await apiRequest("GET", "/api/me/notifications", {
        token: seed.owner.token,
      });
      const { items } = await notifications.json<{ items: { id: string }[] }>();
      expect(items).toEqual([
        expect.objectContaining({
          kind: "emergency_deletion.rejected",
          roomId: null,
          messageId: null,
          targetId: null,
        }),
      ]);
      const read = await apiRequest(
        "POST",
        `/api/me/notifications/${items[0]?.id}/read`,
        { token: seed.owner.token },
      );
      expect(await read.json()).toMatchObject({
        roomId: null,
        messageId: null,
        targetId: null,
      });
      const audit = await env.DB.prepare(
        "SELECT detail FROM audit_logs WHERE action = 'emergency_deletion_request.reject' AND target_id = ?",
      )
        .bind(reply)
        .first<{ detail: string }>();
      expect(JSON.parse(audit?.detail ?? "null")).toEqual({
        roomId: seed.department.announcementChannelId,
        requestId: id,
      });
    },
  );

  it("#482 7-2 AC-7: 承認で投稿・添付・索引・通知・監査をまとめて確定する", async () => {
    const { messageId, attachmentId } = await seedModeratedAttachment(
      seed.department.announcementChannelId,
      seed.author.userId,
    );
    expect(await moderationSearchDocuments(messageId)).not.toHaveLength(0);
    const changeId = newUlid();
    await env.DB.prepare(
      "INSERT INTO message_change_requests (id, message_id, requested_by, kind, status, created_at) VALUES (?, ?, ?, 'delete', 'pending', ?)",
    )
      .bind(changeId, messageId, seed.owner.userId, new Date().toISOString())
      .run();
    const id = await createPending(messageId);
    const token = await newSessionFor(seed.admin.userId, 0);
    // 後始末だけを失敗させ、承認で付けた削除の印が残ることを確かめる。
    await env.DB.prepare(
      "CREATE TRIGGER test_482_attachment_purge BEFORE DELETE ON message_attachments BEGIN SELECT RAISE(ABORT, 'test_482_attachment_purge'); END",
    ).run();
    const errors: unknown[] = [];
    const log = vi.spyOn(console, "error").mockImplementation((line) => {
      errors.push(line);
    });
    const response = await decide("approve", token, id).finally(async () => {
      log.mockRestore();
      await env.DB.prepare("DROP TRIGGER test_482_attachment_purge").run();
    });
    expect(errors).toEqual([
      expect.stringContaining("メッセージの添付の後始末に失敗した"),
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id,
      status: "approved",
      decidedBy: seed.admin.userId,
      decidedAt: expect.any(String),
    });
    const page = await list(seed.owner.token, "?scope=mine&status=approved");
    expect(await page.json()).toMatchObject({
      scope: "mine",
      items: [{ id, message: { id: messageId, deleted: true, body: null } }],
    });
    expect(await attachmentDeletion(attachmentId)).toMatchObject({
      deleted_at: expect.any(String),
      deleted_by: seed.admin.userId,
    });
    expect(await moderationSearchDocuments(messageId)).toEqual([]);
    const message = await env.DB.prepare(
      "SELECT deleted_by FROM messages WHERE id = ?",
    )
      .bind(messageId)
      .first();
    expect(message).toEqual({ deleted_by: seed.admin.userId });
    const notifications = await apiRequest("GET", "/api/me/notifications", {
      token: seed.owner.token,
    });
    expect(await notifications.json()).toMatchObject({
      items: [
        {
          kind: "emergency_deletion.approved",
          roomId: null,
          messageId: null,
          targetId: null,
        },
      ],
    });
    const audit = await env.DB.prepare(
      "SELECT detail FROM audit_logs WHERE action = 'emergency_deletion_request.approve' AND target_id = ?",
    )
      .bind(messageId)
      .first<{ detail: string }>();
    expect(JSON.parse(audit?.detail ?? "null")).toEqual({
      roomId: seed.department.announcementChannelId,
      requestId: id,
      resolvedRequestIds: changeId,
    });
    expect(
      await env.DB.prepare(
        "SELECT status FROM message_change_requests WHERE id = ?",
      )
        .bind(changeId)
        .first(),
    ).toEqual({ status: "resolved" });
  });

  it.each(["approve", "reject", "cancel"] as const)(
    "#482 AC-2: 承認と %s が競合しても一方だけを確定する",
    async (other) => {
      const id = await createPending();
      const token = await newSessionFor(seed.admin.userId, 0);
      const responses = await Promise.all([
        decide("approve", token, id),
        other === "cancel"
          ? cancel(seed.owner.token, id)
          : decide(other, token, id, other === "reject" ? {} : undefined),
      ]);
      expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
      const current = await env.DB.prepare(
        "SELECT status FROM emergency_deletion_requests WHERE id = ?",
      )
        .bind(id)
        .first();
      expect(current).toEqual({
        status:
          responses[0].ok || other === "approve"
            ? "approved"
            : other === "reject"
              ? "rejected"
              : "cancelled",
      });
    },
  );
});
