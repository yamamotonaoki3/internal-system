import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanupAnnouncementChangeRequests,
  EMERGENCY_DELETION_TEST_REASON,
  seedAnnouncementChangeRequests,
} from "../../test/announcement-moderation-fixtures";
import { apiRequest } from "../../test/api-request";
import { makeOwner } from "../../test/department-fixtures";
import { insertDm } from "../../test/dm-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  deleteMessage,
  failureAuditLines,
  newSessionFor,
} from "../../test/message-modify-fixtures";
import { newUlid } from "../lib/ulid";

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
        "DELETE FROM notifications WHERE user_id = ? AND kind IN ('emergency_deletion.submitted', 'emergency_deletion.cancelled')",
      ).bind(seed.admin.userId),
      env.DB.prepare(
        "DELETE FROM audit_logs WHERE actor_id = ? AND action IN ('emergency_deletion_request.create', 'emergency_deletion_request.cancel')",
      ).bind(seed.owner.userId),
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
