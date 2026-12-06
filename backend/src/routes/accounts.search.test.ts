import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  AUTH_TRACE_PREFIX,
  SESSION_COOKIE,
  cleanupAuthTestData,
  insertSession,
  newThrottleKey,
} from "../../test/auth-fixtures";
import { newPiiKey, newSetupToken } from "../../test/random-secrets";
import {
  cleanupRoleTestData,
  insertAssignment,
  insertDepartment,
  insertUser,
  testId,
} from "../../test/role-fixtures";
import { app } from "../index";
import { ROLE_IDS } from "../lib/permissions";

let department: string;
let withDepartment: string;
let withoutDepartment: string;
let inactive: string;
let tokens: Record<"admin" | "owner" | "member", string>;
let testEnv: Env;

beforeEach(async () => {
  const bindings = {
    ...env,
    LOGIN_THROTTLE_KEY: newThrottleKey(),
    PII_ENCRYPTION_KEY: newPiiKey(),
    SETUP_TOKEN: newSetupToken(),
  };
  testEnv = bindings;
  department = await insertDepartment("463ルート部署");
  const adminsDepartment = await insertDepartment("463操作する人の部署");
  const admin = await insertUser("testuser_463_admin", adminsDepartment);
  const owner = await insertUser("testuser_463_owner", adminsDepartment);
  const member = await insertUser("testuser_463_member", adminsDepartment);
  await insertAssignment(admin, ROLE_IDS.globalAdmin, "company", null);
  await insertAssignment(owner, ROLE_IDS.owner, "department", adminsDepartment);
  await insertAssignment(member, ROLE_IDS.member, "company", null);
  withDepartment = await insertUser("testuser_463_assigned", department);
  withoutDepartment = await insertUser("testuser_463_unassigned", department);
  inactive = await insertUser("testuser_463_disabled", department, {
    isActive: false,
  });
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET must_change_password = 0 WHERE id IN (?, ?, ?)",
    ).bind(admin, owner, member),
    env.DB.prepare(
      "UPDATE users SET department_id = NULL WHERE id IN (?, ?)",
    ).bind(withoutDepartment, inactive),
  ]);
  const now = new Date().toISOString();
  tokens = {
    admin: (await insertSession(admin, { createdAt: now })).token,
    owner: (await insertSession(owner, { createdAt: now })).token,
    member: (await insertSession(member, { createdAt: now })).token,
  };
});

afterEach(async () => {
  await cleanupAuthTestData();
  await cleanupRoleTestData();
});

function list(
  query: Record<string, string>,
  role: keyof typeof tokens | null = "admin",
) {
  const headers = new Headers({
    "X-Request-Id": `${AUTH_TRACE_PREFIX}${crypto.randomUUID()}`,
  });
  if (role !== null) headers.set("Cookie", `${SESSION_COOKIE}=${tokens[role]}`);
  return app.request(
    `/api/admin/accounts?${new URLSearchParams(query)}`,
    { headers },
    testEnv,
  );
}

async function ok(query: Record<string, string>) {
  const response = await list(query);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    items: { id: string }[];
    nextCursor: string | null;
  };
}

it("#463 AC-1: 空白を除いた検索語に一致する行を既存の項目で返す", async () => {
  const { items } = await ok({ q: " 　463_ASSIG　 " });
  expect(items.map((item) => item.id)).toEqual([withDepartment]);
  expect(Object.keys(items[0] ?? {}).sort()).toEqual([
    "active",
    "createdAt",
    "department",
    "displayName",
    "email",
    "extension",
    "id",
    "jobTitle",
    "loginId",
    "mustChangePassword",
  ]);
});

it("#463 AC-2: 部署ULID・所属なし・状態をそれぞれ絞り込みに反映する", async () => {
  expect((await ok({ department })).items.map((item) => item.id)).toEqual([
    withDepartment,
  ]);
  expect(
    (await ok({ department: "none" })).items.map((item) => item.id),
  ).toEqual([inactive, withoutDepartment]);
  expect(
    (await ok({ state: "inactive" })).items.map((item) => item.id),
  ).toEqual([inactive]);
  expect(
    (await ok({ department: "none", state: "active" })).items.map(
      (item) => item.id,
    ),
  ).toEqual([withoutDepartment]);
  expect(
    new Set(
      (await ok({ state: "all", q: "463_" })).items.map((item) => item.id),
    ),
  ).toEqual(new Set((await ok({ q: "463_" })).items.map((item) => item.id)));
  expect(await ok({ department: testId("MISSING") })).toEqual({
    items: [],
    nextCursor: null,
  });
});

it.each(["長".repeat(100), ` 　${"長".repeat(100)}　 `, "𠮷".repeat(50)])(
  "#463 AC-1: UTF-16で上限内の語 %s を受け付ける",
  async (q) => expect(await ok({ q })).toEqual({ items: [], nextCursor: null }),
);

it.each(["長".repeat(101), `${"𠮷".repeat(50)}長`, "", " 　 "])(
  "#463 AC-1: 上限を超えるか空の語 %s を422にする",
  async (q) => {
    const response = await list({ q });
    expect(response.status).toBe(422);
    const error: unknown = await response.json();
    expect(error).toMatchObject({ code: "VALIDATION_ERROR", fields: ["q"] });
    if (q.trim() !== "") expect(JSON.stringify(error)).not.toContain(q);
  },
);

it.each<Record<string, string>>([
  { department: "invalid" },
  { state: "unknown" },
  { unknown: "1" },
])("#463 AC-2: 不正または未知のクエリ %j を拒否する", async (query) => {
  const response = await list(query);
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
});

it.each([null, "owner", "member"] as const)(
  "#463 AC-5: 全体管理者以外（%s）には、入力の正誤にかかわらず一覧を返さない",
  async (role) => {
    for (const query of [
      { q: "463", department, state: "all" },
      { q: "", department, state: "x" },
    ]) {
      const response = await list(query, role);
      expect(response.status).toBe(role === null ? 401 : 403);
      const error: unknown = await response.json();
      expect(error).toMatchObject({
        code: role === null ? "UNAUTHENTICATED" : "FORBIDDEN",
      });
      expect(error).not.toHaveProperty("items");
    }
  },
);
