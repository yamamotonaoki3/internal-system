import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_TRACE_PREFIX,
  SESSION_COOKIE,
  cleanupAuthTestData,
  insertSession,
  newThrottleKey,
} from "../../test/auth-fixtures";
import {
  cleanupDepartmentTestData,
  departmentRow,
  insertMember,
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
} from "../../test/department-fixtures";
import { apiRequest } from "../../test/api-request";
import { insertClient } from "../../test/case-request-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import { register } from "../../test/personal-space-fixtures";
import { newPiiKey, newSetupToken } from "../../test/random-secrets";
import { insertUser, testId } from "../../test/role-fixtures";
import { loadConfig } from "../config";
import { app } from "../index";

const origin = loadConfig(env).allowedOrigins[0] ?? "";
let department: Awaited<ReturnType<typeof insertDepartmentWithChannels>>;
let home: typeof department;
let admin: string;
let token: string;
let runtime: Env;

async function sessionFor(id: string, recent: boolean) {
  await env.DB.prepare("UPDATE users SET must_change_password = 0 WHERE id = ?")
    .bind(id)
    .run();
  const now = new Date().toISOString();
  const session = await insertSession(id, { createdAt: now });
  if (recent) {
    await env.DB.prepare(
      "UPDATE sessions SET reauthenticated_at = ? WHERE id = ?",
    )
      .bind(now, session.id)
      .run();
  }
  return session.token;
}

function request(
  operation: "deactivation" | "deactivate",
  options: {
    id?: string;
    token?: string | null;
    body?: unknown;
    origin?: string;
  } = {},
) {
  const method = operation === "deactivation" ? "GET" : "POST";
  const headers = new Headers({
    Origin: options.origin ?? origin,
    "X-Request-Id": `${AUTH_TRACE_PREFIX}${crypto.randomUUID()}`,
  });
  if (options.token !== null)
    headers.set("Cookie", `${SESSION_COOKIE}=${options.token ?? token}`);
  if (method === "POST") headers.set("Content-Type", "application/json");
  return app.request(
    `/api/admin/departments/${options.id ?? department.id}/${operation}`,
    {
      method,
      headers,
      body:
        method === "POST"
          ? JSON.stringify(options.body ?? { version: 3 })
          : undefined,
    },
    runtime,
  );
}

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  runtime = {
    ...env,
    LOGIN_THROTTLE_KEY: newThrottleKey(),
    SETUP_TOKEN: newSetupToken(),
    PII_ENCRYPTION_KEY: newPiiKey(),
  } as unknown as Env;
  department = await insertDepartmentWithChannels("テスト部署154", {
    version: 3,
  });
  home = await insertDepartmentWithChannels("テスト本部154");
  admin = await insertUser("testuser_154_admin", home.id);
  await makeGlobalAdmin(admin);
  await makeOwner(admin, department.id);
  token = await sessionFor(admin, true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAuthTestData();
  await env.DB.prepare("DELETE FROM personal_items WHERE target_id = ?")
    .bind(department.dedicatedChannelId)
    .run();
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM emergency_deletion_requests WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)",
    ).bind(department.announcementChannelId),
    env.DB.prepare(
      "DELETE FROM message_change_requests WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)",
    ).bind(department.announcementChannelId),
    env.DB.prepare("DELETE FROM messages WHERE room_id = ?").bind(
      department.announcementChannelId,
    ),
    env.DB.prepare(
      "DELETE FROM clients WHERE name = '[UNIT_TEST]部署無効化154の取引先'",
    ),
  ]);
  await cleanupDepartmentTestData();
});

describe("#154 EP-2-35・条件の確認", () => {
  it("無効化後は異動・案件の申請・お知らせの依頼・緊急削除の承認が拒否され、オーナー資格のない社員の緊急削除の申請は403で拒否される。いずれも行や通知を追加しない", async () => {
    const employee = await insertUser("testuser_154_transfer", home.id);
    const requester = await insertUser("testuser_154_requester", home.id);
    const requesterToken = await sessionFor(requester, false);
    const client = await insertClient("部署無効化154の取引先", { code: "QZA" });
    const post = await insertMessage({
      roomId: department.announcementChannelId,
      senderId: employee,
    });
    const requested = testId("REQ");
    await env.DB.prepare(
      "INSERT INTO emergency_deletion_requests (id, message_id, requested_by, reason, status, created_at) VALUES (?, ?, ?, 'テスト154', 'pending', ?)",
    )
      .bind(requested, post, requester, new Date().toISOString())
      .run();
    expect((await request("deactivate")).status).toBe(200);

    const snapshot = () =>
      env.DB.prepare(
        `SELECT
      (SELECT count(*) FROM users WHERE department_id = ?) AS members,
      (SELECT count(*) FROM case_creation_requests WHERE client_id = ?) AS cases,
      (SELECT count(*) FROM message_change_requests WHERE message_id = ?) AS changes,
      (SELECT count(*) FROM emergency_deletion_requests WHERE message_id = ?) AS emergencies,
      (SELECT count(*) FROM notifications) AS notifications,
      (SELECT deleted_at FROM messages WHERE id = ?) AS deletedAt,
      (SELECT status FROM emergency_deletion_requests WHERE id = ?) AS requestStatus`,
      )
        .bind(department.id, client.id, post, post, post, requested)
        .first();
    const before = await snapshot();
    expect(before).toMatchObject({
      members: 0,
      cases: 0,
      changes: 0,
      emergencies: 1,
      deletedAt: null,
      requestStatus: "void",
    });

    for (const { path, body, status, code, asRequester } of [
      {
        path: `/api/admin/accounts/${employee}/transfer`,
        body: { departmentId: department.id },
        status: 422,
        code: "VALIDATION_ERROR",
      },
      {
        path: "/api/case-requests",
        body: {
          clientId: client.id,
          title: "部署無効化154の案件",
          departmentIds: [department.id],
        },
        status: 422,
        code: "VALIDATION_ERROR",
        asRequester: true,
      },
      {
        path: `/api/messages/${post}/change-requests`,
        body: { kind: "edit" },
        status: 409,
        code: "CONFLICT",
      },
      // 引き継ぎ済みなので、この社員は部署のオーナーとして申請できない。
      {
        path: `/api/messages/${post}/emergency-deletion-requests`,
        body: { reason: "テスト154" },
        status: 403,
        code: "FORBIDDEN",
        asRequester: true,
      },
      {
        path: `/api/emergency-deletion-requests/${requested}/approve`,
        body: {},
        status: 409,
        code: "CONFLICT",
      },
    ]) {
      const response = await apiRequest("POST", path, {
        token: asRequester ? requesterToken : token,
        body,
      });
      expect(response.status, path).toBe(status);
      expect(await response.json(), path).toMatchObject({ code });
    }
    expect(await snapshot()).toEqual(before);
  });
  it("C-138(4) の無効化の後も未参加の社員が公開チャンネルを閲覧し、参加者は整理スペースに登録できる", async () => {
    const member = await insertUser("testuser_154_member", home.id);
    const memberToken = await sessionFor(member, false);
    await insertMember(department.dedicatedChannelId, admin);
    expect((await request("deactivate")).status).toBe(200);
    const detail = await apiRequest(
      "GET",
      `/api/channels/${department.dedicatedChannelId}`,
      { token: memberToken },
    );
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      readOnly: true,
      joined: false,
    });
    const saved = await register(
      token,
      "channel",
      department.dedicatedChannelId,
    );
    expect(saved.status).toBe(201);
    expect(await saved.json()).toMatchObject({
      targetType: "channel",
      targetId: department.dedicatedChannelId,
    });
  });
  it("2-1 AC-14 の条件と件数を返し、無効化の後に状態と版が変わる", async () => {
    const status = await request("deactivation");
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({
      id: department.id,
      name: department.name,
      isActive: true,
      version: 3,
      memberCount: 0,
      ownerHandedOver: true,
      caseCount: 0,
      requestCount: 0,
      canDeactivate: true,
    });
    const changed = await request("deactivate");
    expect(changed.status).toBe(200);
    expect(changed.headers.get("Cache-Control")).toContain("no-store");
    expect(await changed.json()).toEqual({
      id: department.id,
      isActive: false,
      version: 4,
      updatedAt: expect.any(String),
    });
    expect(await departmentRow(department.id)).toMatchObject({
      is_active: 0,
      version: 4,
    });
    expect(await (await request("deactivation")).json()).toMatchObject({
      version: 4,
      isActive: false,
      canDeactivate: false,
    });
  });

  it.each(["deactivation", "deactivate"] as const)(
    "未認証・権限なし・対象なしを区別する（%s）",
    async (operation) => {
      const member = await insertUser("testuser_154_member", home.id);
      const memberToken = await sessionFor(member, false);
      expect((await request(operation, { token: null })).status).toBe(401);
      const denied = await request(operation, {
        token: memberToken,
        id: testId("MISS"),
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: "FORBIDDEN" });
      const missing = await request(operation, { id: testId("MISS") });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ code: "NOT_FOUND" });
    },
  );

  it("POST は形と送信元を検証し、先に認可した全体管理者に再認証を求める", async () => {
    const invalidRead = await request("deactivation", { id: "bad" });
    expect(invalidRead.status).toBe(422);
    expect(await invalidRead.json()).toMatchObject({
      code: "VALIDATION_ERROR",
    });
    for (const options of [
      { body: {} },
      { body: { version: 0 } },
      { body: { version: 3, extra: true } },
      { id: "bad" },
    ]) {
      const invalid = await request("deactivate", options);
      expect(invalid.status).toBe(422);
      expect(await invalid.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    }
    const foreign = await request("deactivate", {
      origin: "https://example.com",
    });
    expect(foreign.status).toBe(403);
    const stale = await request("deactivate", {
      token: await sessionFor(admin, false),
    });
    expect(stale.status).toBe(403);
    expect(await stale.json()).toMatchObject({ code: "REAUTH_REQUIRED" });
    expect(await departmentRow(department.id)).toMatchObject({
      is_active: 1,
      version: 3,
    });
  });
});
