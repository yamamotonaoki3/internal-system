import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  AUTH_TRACE_PREFIX,
  SCRYPT_TEST_TIMEOUT_MS,
  SESSION_COOKIE,
  TEST_IP,
  TEST_PASSWORD,
  TEST_PASSWORD_HASH,
  authAuditRows,
  cleanupAuthTestData,
  hmacHex,
  insertSession,
  newThrottleKey,
  sessionRow,
  setUserPassword,
} from "../../test/auth-fixtures";
import {
  cleanupDepartmentTestData,
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
} from "../../test/department-fixtures";
import { insertUser } from "../../test/role-fixtures";
import { loadConfig } from "../config";
import { app } from "../index";
import * as password from "../lib/password";

const config = loadConfig(env);
const origin = config.allowedOrigins[0] ?? "";
const targetLoginId = "testuser_127_route_target";
const successBody = z.strictObject({
  id: z.string(),
  initialPassword: z.string().min(1),
});
let actor: string;
let owner: string;
let target: string;
let throttleKey: string;
let logLines: string[];

async function request(
  method: "GET" | "POST",
  url: string,
  options: { token?: string; origin?: string; body?: object } = {},
) {
  const headers = new Headers({
    Origin: options.origin ?? origin,
    "CF-Connecting-IP": TEST_IP,
    "X-Request-Id": `${AUTH_TRACE_PREFIX}127-${crypto.randomUUID()}`,
  });
  if (options.token !== undefined)
    headers.set("Cookie", `${SESSION_COOKIE}=${options.token}`);
  if (options.body !== undefined)
    headers.set("Content-Type", "application/json");
  return app.request(
    url,
    { method, headers, body: JSON.stringify(options.body) },
    {
      ...env,
      LOGIN_THROTTLE_KEY: throttleKey,
    },
  );
}

async function session(userId: string, reauthAge: number | null = 60_000) {
  const now = new Date();
  const result = await insertSession(userId, { createdAt: now.toISOString() });
  if (reauthAge !== null) {
    await env.DB.prepare(
      "UPDATE sessions SET reauthenticated_at = ? WHERE id = ?",
    )
      .bind(new Date(now.getTime() - reauthAge).toISOString(), result.id)
      .run();
  }
  return result;
}

const endpoint = (id: string) => `/api/admin/accounts/${id}/password-reissue`;
const login = (password: string) =>
  request("POST", "/api/auth/login", {
    body: { loginId: targetLoginId, password },
  });
const getSession = (token: string) =>
  request("GET", "/api/auth/session", { token });
const targetState = () =>
  env.DB.prepare(
    "SELECT password_hash, must_change_password FROM users WHERE id = ?",
  )
    .bind(target)
    .first<{ password_hash: string; must_change_password: number }>();
const audits = async () =>
  (await authAuditRows()).filter(
    ({ action }) => action === "account.password_reissue",
  );
const post = (token: string) => request("POST", endpoint(target), { token });

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  throttleKey = newThrottleKey();
  logLines = [];
  const capture = (...args: unknown[]) => {
    logLines.push(args.map(String).join(" "));
  };
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(capture);
  }
  const department = await insertDepartmentWithChannels("127 結合部署");
  actor = await insertUser("testuser_127_route_admin", department.id);
  owner = await insertUser("testuser_127_route_owner", department.id);
  target = await insertUser(targetLoginId, department.id);
  await makeGlobalAdmin(actor);
  await makeOwner(owner, department.id);
  for (const userId of [target, actor, owner])
    await setUserPassword(userId, TEST_PASSWORD_HASH);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAuthTestData(
    await Promise.all(
      [TEST_IP, targetLoginId].map((value) => hmacHex(throttleKey, value)),
    ),
  );
  await cleanupDepartmentTestData();
});

async function expectRejected(
  response: Response,
  status: number,
  code: string,
) {
  expect(response.status).toBe(status);
  const body: unknown = await response.json();
  expect(body).toMatchObject({ code });
  expect(body).not.toHaveProperty("initialPassword");
}

describe("#127 AC-1a・AC-3: 入口で拒否した操作は変更と監査を残さない", () => {
  it.each([
    ["未ログイン", 401, "UNAUTHENTICATED"],
    ["オーナー", 403, "FORBIDDEN"],
    ["一般社員", 403, "FORBIDDEN"],
    ["許可されていない送信元", 403, "FORBIDDEN_ORIGIN"],
    ["操作者が初回変更前", 403, "PASSWORD_CHANGE_REQUIRED"],
    ["再認証なし", 403, "REAUTH_REQUIRED"],
    ["再認証が5分を超えた", 403, "REAUTH_REQUIRED"],
    ["操作者本人", 422, "VALIDATION_ERROR"],
    ["生成の候補を使い切った", 503, "SERVICE_UNAVAILABLE"],
  ] as const)("%sの場合は %s %s", async (condition, status, code) => {
    const now = new Date().toISOString();
    const existing = await insertSession(target, { createdAt: now });
    const before = await targetState();
    const beforeSession = await sessionRow(existing.id);
    if (condition === "操作者が初回変更前") {
      await setUserPassword(actor, TEST_PASSWORD_HASH, {
        mustChangePassword: true,
      });
    }
    if (condition === "生成の候補を使い切った") {
      vi.spyOn(password, "generateInitialPassword").mockReturnValue(
        "Password123!",
      );
    }
    const user =
      condition === "オーナー"
        ? owner
        : condition === "一般社員"
          ? target
          : actor;
    const reauthAge =
      condition === "再認証なし"
        ? null
        : condition === "再認証が5分を超えた"
          ? 300_001
          : 60_000;
    const token =
      condition === "未ログイン"
        ? undefined
        : (await session(user, reauthAge)).token;
    const response = await request(
      "POST",
      endpoint(condition === "操作者本人" ? actor : target),
      {
        ...(token !== undefined && { token }),
        ...(condition === "許可されていない送信元" && {
          origin: "https://forbidden.example.com",
        }),
      },
    );
    await expectRejected(response, status, code);
    expect(await targetState()).toEqual(before);
    expect(await sessionRow(existing.id)).toEqual(beforeSession);
    expect(await audits()).toHaveLength(0);
  });
});

describe("#127 再発行の確定", { timeout: SCRYPT_TEST_TIMEOUT_MS }, () => {
  it("AC-1d・1f・AC-2・AC-3: 一時パスワードの応答、旧パスワードの失効、初回変更の強制、監査を確かめる", async () => {
    const admin = await session(actor);
    const existing = await session(target);
    const response = await post(admin.token);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const result = successBody.safeParse(await response.json());
    expect(result.success, "成功応答のキーと型").toBe(true);
    if (!result.success) throw new Error("再発行の成功応答の形式が不正です");
    const { id, initialPassword } = result.data;
    expect(id).toBe(target);
    const state = await targetState();
    expect(state?.must_change_password).toBe(1);
    expect(state?.password_hash === initialPassword).toBe(false);
    expect(
      await password.verifyPassword(
        initialPassword,
        state?.password_hash ?? "",
      ),
    ).toBe(true);
    expect(logLines.some((line) => line.includes(initialPassword))).toBe(false);
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.detail).toBeNull();
    await expectRejected(
      await getSession(existing.token),
      401,
      "UNAUTHENTICATED",
    );
    expect((await getSession(admin.token)).status).toBe(200);
    await expectRejected(
      await login(TEST_PASSWORD),
      401,
      "INVALID_CREDENTIALS",
    );
    const signedIn = await login(initialPassword);
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toMatchObject({ mustChangePassword: true });
    const cookie = signedIn.headers.get("Set-Cookie");
    const token = cookie?.split(";")[0]?.slice(SESSION_COOKIE.length + 1) ?? "";
    await expectRejected(
      await request("GET", "/api/me", { token }),
      403,
      "PASSWORD_CHANGE_REQUIRED",
    );
  });

  it("AC-1g: 並行して生成した2要求の一方だけが確定する", async () => {
    const admin = await session(actor);
    const bothGenerated = gate();
    const firstMayContinue = gate();
    const secondMayContinue = gate();
    const arrivals: string[] = [];
    const hashPassword = password.hashPassword;
    vi.spyOn(password, "hashPassword").mockImplementation(async (candidate) => {
      arrivals.push(candidate);
      if (arrivals.length === 1) {
        await firstMayContinue.promise;
      } else {
        bothGenerated.resolve();
        await secondMayContinue.promise;
      }
      return hashPassword(candidate);
    });
    const first = post(admin.token);
    const second = post(admin.token);
    const results = Promise.allSettled([first, second]);
    try {
      const stage = await Promise.race([
        bothGenerated.promise.then(() => "生成"),
        first.then(() => "応答"),
        second.then(() => "応答"),
      ]);
      expect(stage).toBe("生成");
      firstMayContinue.resolve();
      const winner = await Promise.race([first, second]);
      expect(winner.status).toBe(200);
      expect(await audits()).toHaveLength(1);
    } finally {
      firstMayContinue.resolve();
      secondMayContinue.resolve();
      await results;
    }
    const replies = (await results).flatMap((reply) =>
      reply.status === "fulfilled" ? [reply.value] : [],
    );
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
    const ok = replies.find(({ status }) => status === 200);
    const conflict = replies.find(({ status }) => status === 409);
    const result = successBody.safeParse(await ok?.json());
    expect(result.success, "成功応答の形式").toBe(true);
    if (!result.success) throw new Error("再発行の成功応答の形式が不正です");
    const error: unknown = await conflict?.json();
    expect(error).toMatchObject({ code: "CONFLICT", reason: "target_changed" });
    expect(error).not.toHaveProperty("initialPassword");
    expect(await audits()).toHaveLength(1);
    expect((await login(result.data.initialPassword)).status).toBe(200);
    const losing = arrivals.find(
      (candidate) => candidate !== result.data.initialPassword,
    );
    expect(losing !== undefined, "敗者の候補").toBe(true);
    if (losing === undefined)
      throw new Error("一時パスワードの候補を区別できません");
    await expectRejected(await login(losing), 401, "INVALID_CREDENTIALS");
  });

  it("AC-1g: 判定後に操作者のセッションが失効した場合は401で、更新しない", async () => {
    const admin = await session(actor);
    const existing = await session(target);
    const before = await targetState();
    const beforeSession = await sessionRow(existing.id);
    vi.spyOn(password, "hashPassword").mockImplementationOnce(async () => {
      await env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ?")
        .bind(new Date().toISOString(), admin.id)
        .run();
      return "unit-127-unused-hash";
    });
    await expectRejected(await post(admin.token), 401, "UNAUTHENTICATED");
    expect(await targetState()).toEqual(before);
    expect(await sessionRow(existing.id)).toEqual(beforeSession);
    expect(await audits()).toHaveLength(0);
  });
});
