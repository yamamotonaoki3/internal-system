import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiRequest, testApplication } from "../../test/api-request";
import { requestEnv } from "../../test/attachment-fixtures";
import {
  insertManagedChannel,
  manageAudits,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  completionRecipients,
  holdPurgeStep,
  markPurging,
  purgeRecord,
} from "../../test/channel-purge-fixtures";
import {
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
} from "../../test/department-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  insertModifyUser,
  failureAuditLines,
  newSessionFor,
  type ModifyUser,
} from "../../test/message-modify-fixtures";
import { testId } from "../../test/role-fixtures";
import { channelPurgeJob } from "../services/channel-purge-runner";
import { adminChannelRoutes } from "./admin-channels";

const path = (roomId: string) => `/api/admin/channels/${roomId}/purge`;
const roomIds = new Set<string>();
let admin: ModifyUser;
let owner: ModifyUser;
let member: ModifyUser;
let roomId: string;
let departmentId: string;

beforeEach(async () => {
  const department = await insertDepartmentWithChannels("#498 検証部署");
  departmentId = department.id;
  admin = await insertModifyUser("testuser_498_admin", departmentId, 1000);
  owner = await insertModifyUser("testuser_498_owner", departmentId, 1000);
  member = await insertModifyUser("testuser_498_member", departmentId, 1000);
  await makeGlobalAdmin(admin.userId);
  await makeOwner(owner.userId, departmentId);
  roomId = await insertManagedChannel("#498 検証チャンネル", {
    departmentId,
    visibility: "private",
    members: [member.userId],
  });
  roomIds.add(roomId);
  await markArchived(roomId, owner.userId);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupPurgeScenario(roomIds);
  roomIds.clear();
});

const payload = { version: 2, reason: "　[UNIT_TEST]#498 削除理由 " };
const post = (
  target: string,
  token: string | null,
  body: unknown = payload,
  context = createExecutionContext(),
  origin?: string,
) => apiRequest("POST", path(target), { token, body, context, origin });

it.each([undefined, "false", "TRUE", true])(
  "#498 2-6 AC-7（レビュー2）: 設定 %s では新しい削除の受付を閉じ、確定済みの削除を続ける",
  async (value) => {
    const confirmed = await insertManagedChannel("#498 受付を閉じる前に確定", {
      departmentId,
    });
    roomIds.add(confirmed);
    await markArchived(confirmed, admin.userId);
    await markPurging(confirmed, admin.userId);
    const bindings = { CHANNEL_PURGE_ENABLED: value };
    const context = createExecutionContext();
    const rejected = await apiRequest("POST", path(roomId), {
      token: admin.token,
      body: payload,
      context,
      bindings,
    });
    expect(rejected.status).toBe(503);
    expect(await rejected.json()).toEqual({
      code: "SERVICE_UNAVAILABLE",
      message: "チャンネルの物理削除の受け付けを一時停止しています",
    });
    const invalidForAdmin = await apiRequest("POST", path("invalid"), {
      token: admin.token,
      body: {},
      bindings,
    });
    expect(invalidForAdmin.status).toBe(503);
    await waitOnExecutionContext(context);
    expect(await purgeRecord(roomId)).toBeNull();
    expect(await manageAudits(roomId, "channel.purge")).toEqual([]);
    const invalid = await apiRequest("POST", path("invalid"), {
      token: owner.token,
      body: {},
      bindings,
    });
    expect(invalid.status).toBe(403);
    const list = await apiRequest("GET", "/api/admin/deleted-items", {
      token: admin.token,
      bindings,
    });
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      items: [{ id: roomId, canPurge: false, canRestore: true }],
    });
    await channelPurgeJob().run(requestEnv(bindings));
    expect(await completionRecipients(confirmed)).toEqual([admin.userId]);
    expect(await completionRecipients(roomId)).toEqual([]);
  },
);

it("#498 2-6 AC-7（再レビュー1）: 受付停止後も、停止前に通過していた要求は遅れて確定できる", async () => {
  const entered = holdPurgeStep();
  const resume = holdPurgeStep();
  const db = new Proxy(env.DB, {
    get(target, property) {
      if (property === "batch")
        return async (statements: D1PreparedStatement[]) => {
          entered.resolve();
          await resume.promise;
          return target.batch(statements);
        };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const context = createExecutionContext();
  const admitted = apiRequest("POST", path(roomId), {
    token: admin.token,
    body: payload,
    context,
    bindings: { DB: db, CHANNEL_PURGE_ENABLED: "true" },
  });
  try {
    await Promise.race([
      entered.promise,
      admitted.then(() => {
        throw new Error("削除の確定前に止められませんでした");
      }),
    ]);
    const closed = await apiRequest("POST", path(roomId), {
      token: admin.token,
      body: payload,
      bindings: { CHANNEL_PURGE_ENABLED: "false" },
    });
    expect(closed.status).toBe(503);
    expect(await purgeRecord(roomId)).toBeNull();

    resume.resolve();
    expect((await admitted).status).toBe(202);
    expect(await purgeRecord(roomId)).not.toBeNull();
  } finally {
    resume.resolve();
    await admitted;
    await waitOnExecutionContext(context);
  }
  expect(await purgeRecord(roomId)).toMatchObject({
    completed_at: expect.any(String),
  });
});

it("#498 2-6 AC-7（AC-1）: 一般社員と部署のオーナーへの拒否は ID や本文に依存しない", async () => {
  const logs: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) =>
    logs.push(String(line)),
  );
  for (const { token } of [member, owner]) {
    const cases = [
      [roomId, payload],
      [testId("MISSING"), payload],
      ["invalid", { bad: true }],
    ] as const;
    const replies = await Promise.all(
      cases.map(([id, body]) => post(id, token, body)),
    );
    expect(replies.map((response) => response.status)).toEqual([403, 403, 403]);
    const errors = await Promise.all(
      replies.map((response) => response.json()),
    );
    expect(errors[0]).toMatchObject({ code: "FORBIDDEN" });
    expect(errors[1]).toEqual(errors[0]);
    expect(errors[2]).toEqual(errors[0]);
  }
  expect(
    failureAuditLines(logs).filter(
      (line) => line.body === "perm.deleted.purge",
    ),
  ).toHaveLength(3);
  for (const line of logs.filter((entry) =>
    entry.includes('"body":"perm.deleted.purge"'),
  )) {
    expect(JSON.parse(line)).toMatchObject({
      user_id: owner.userId,
      trace_id: expect.stringMatching(/^unit-auth-/),
    });
  }
  expect(await purgeRecord(roomId)).toBeNull();
});

it("#498 2-6 AC-7（AC-1）: 認証・送信元・入力・再認証の順序を守る", async () => {
  const withoutReauth = await newSessionFor(admin.userId, null);
  expect((await post(roomId, null)).status).toBe(401);
  expect(
    (
      await post(
        roomId,
        admin.token,
        payload,
        createExecutionContext(),
        "https://example.com",
      )
    ).status,
  ).toBe(403);
  for (const [body, field] of [
    [{ version: 2 }, "reason"],
    [{ version: 2, reason: "　 " }, "reason"],
    [{ version: 2, reason: "あ".repeat(501) }, "reason"],
    [{ reason: "理由" }, "version"],
    [{ version: 0, reason: "理由" }, "version"],
    [{ version: "2", reason: "理由" }, "version"],
  ] as const) {
    const response = await post(roomId, admin.token, body);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: expect.arrayContaining([field]),
    });
  }
  expect(
    (await post(roomId, admin.token, { ...payload, extra: true })).status,
  ).toBe(422);
  expect((await post("invalid", admin.token)).status).toBe(422);
  const reauth = await post(testId("MISSING"), withoutReauth);
  expect(reauth.status).toBe(403);
  expect(await reauth.json()).toMatchObject({ code: "REAUTH_REQUIRED" });
  expect((await post(testId("MISSING"), admin.token)).status).toBe(404);
});

it("#498 2-6 AC-7（AC-1）: 削除ルートの登録時に対象 ID と本文の検証を取り付ける", async () => {
  const application = testApplication([
    { path: "/api/admin/channels", app: adminChannelRoutes() },
  ]);
  const [wrongId, wrongBody] = await Promise.all([
    apiRequest("POST", path("invalid"), {
      token: admin.token,
      body: payload,
      application,
    }),
    apiRequest("POST", path(roomId), {
      token: admin.token,
      body: { version: 2 },
      application,
    }),
  ]);
  expect(wrongId.status).toBe(422);
  expect(await wrongId.json()).toMatchObject({ fields: ["channelId"] });
  expect(wrongBody.status).toBe(422);
  expect(await wrongBody.json()).toMatchObject({ fields: ["reason"] });
});

it("#498 2-6 AC-8（AC-2）: 削除中は対象が一覧から消え、復元、アーカイブ、変更、再削除も拒否する", async () => {
  await markPurging(roomId, admin.userId, "2099-01-01T00:00:00.000Z");
  const archived = await apiRequest("GET", "/api/admin/deleted-items", {
    token: admin.token,
  });
  expect(await archived.json()).toMatchObject({ items: [] });
  const manageable = await apiRequest(
    "GET",
    "/api/admin/channels?state=archived",
    { token: admin.token },
  );
  expect(await manageable.json()).toMatchObject({ items: [] });
  expect(
    (
      await apiRequest("GET", `/api/admin/channels/${roomId}`, {
        token: admin.token,
      })
    ).status,
  ).toBe(404);
  for (const response of [
    await post(roomId, admin.token),
    await apiRequest("POST", `/api/channels/${roomId}/restore`, {
      token: owner.token,
      body: { version: 2 },
    }),
    await apiRequest("POST", `/api/channels/${roomId}/delete`, {
      token: owner.token,
      body: { version: 2 },
    }),
    await apiRequest("PATCH", `/api/channels/${roomId}`, {
      token: owner.token,
      body: { version: 2, name: "テスト" },
    }),
  ]) {
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "CONFLICT",
      reason: "deleting",
      message: "削除中です",
    });
  }
});

it("#498 2-6 AC-8（AC-3）: 先に復元されていた場合は内容を消さず理由を返す", async () => {
  const restore = await apiRequest("POST", `/api/channels/${roomId}/restore`, {
    token: owner.token,
    body: { version: 2 },
  });
  expect(restore.ok).toBe(true);
  const response = await post(roomId, admin.token);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    reason: "restored",
    message: "復元されたため削除しませんでした",
  });
  expect(await purgeRecord(roomId)).toBeNull();
  expect(await manageAudits(roomId, "channel.purge")).toEqual([]);
});

it("#498 2-6 AC-8（レビュー8）: 非公開の削除中のチャンネルは範囲外の利用者には見つからない", async () => {
  const otherDept = await insertDepartmentWithChannels("#498 範囲外の部署");
  const outsider = await insertModifyUser(
    "testuser_498_other_owner",
    otherDept.id,
    1000,
  );
  const employee = await insertModifyUser(
    "testuser_498_other_employee",
    otherDept.id,
    1000,
  );
  await makeOwner(outsider.userId, otherDept.id);
  await markPurging(roomId, admin.userId, "2099-01-01T00:00:00.000Z");
  const before = await purgeRecord(roomId);
  const absent = testId("MISSING");
  for (const { token } of [outsider, employee]) {
    for (const [method, suffix, body] of [
      ["PATCH", "", { version: 2, name: "テスト" }],
      ["POST", "/restore", { version: 2 }],
      ["POST", "/delete", { version: 2 }],
    ] as const) {
      const [existing, missing] = await Promise.all(
        [roomId, absent].map((id) =>
          apiRequest(method, `/api/channels/${id}${suffix}`, { token, body }),
        ),
      );
      expect(existing.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(await existing.json()).toEqual(await missing.json());
    }
  }
  expect(await purgeRecord(roomId)).toEqual(before);
});

it("#498 2-6 AC-7・AC-8（AC-1・AC-2）: 202 を返し、物理削除と通知はそれぞれ一度だけ確定する", async () => {
  await insertMessage({
    roomId,
    senderId: member.userId,
    body: "[UNIT_TEST]#498 投稿",
  });
  const contexts = [createExecutionContext(), createExecutionContext()];
  const secondSession = await newSessionFor(admin.userId, 1000);
  try {
    const replies = await Promise.all([
      post(roomId, admin.token, payload, contexts[0]),
      post(roomId, secondSession, payload, contexts[1]),
    ]);
    const accepted = replies.filter((response) => response.status === 202);
    expect(accepted).toHaveLength(1);
    expect(await accepted[0]?.json()).toEqual({
      id: roomId,
      state: "deleting",
    });
    expect([404, 409]).toContain(
      replies.find((response) => response.status !== 202)?.status,
    );
  } finally {
    await Promise.all(contexts.map(waitOnExecutionContext));
  }
  expect(
    await env.DB.prepare("SELECT id FROM rooms WHERE id = ?")
      .bind(roomId)
      .first(),
  ).toBeNull();
  expect(await purgeRecord(roomId)).toMatchObject({
    completed_at: expect.any(String),
  });
  expect(await completionRecipients(roomId)).toEqual([admin.userId]);
  const audits = await manageAudits(roomId, "channel.purge");
  expect(audits).toHaveLength(1);
  expect(JSON.parse(audits[0]?.detail ?? "null")).toEqual({
    name: "[UNIT_TEST]#498 検証チャンネル",
    messages: 1,
    replies: 0,
    reactions: 0,
    attachments: 0,
    reason: "[UNIT_TEST]#498 削除理由",
  });
  const auditSearch = await apiRequest("POST", "/api/admin/audit-logs/search", {
    token: admin.token,
    body: { action: "channel.purge", targetType: "channel", targetId: roomId },
  });
  expect(auditSearch.status).toBe(200);
  const auditBody: unknown = await auditSearch.json();
  expect(auditBody).toMatchObject({
    items: [
      expect.objectContaining({ action: "channel.purge", reason: "理由あり" }),
    ],
  });
  expect(JSON.stringify(auditBody)).not.toContain("[UNIT_TEST]#498 削除理由");
});
