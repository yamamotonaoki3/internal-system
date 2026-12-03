import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REAUTH_VALIDITY_MS } from "../../../shared/reauth-policy";
import {
  AUTH_TRACE_PREFIX,
  cleanupAuthTestData,
  insertSession,
  SESSION_COOKIE,
  TEST_IP,
} from "../../test/auth-fixtures";
import {
  cleanupDepartmentTestData,
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
} from "../../test/department-fixtures";
import { insertUser, testId } from "../../test/role-fixtures";
import { loadConfig } from "../config";
import { app } from "../index";

const BASE = "/api/admin/accounts";
const ORIGIN = loadConfig(env).allowedOrigins[0] ?? "";
const ORIGIN_OTHER = "https://testuser-info.example.com";
const BEFORE = {
  email: "testuser_info_target@example.com",
  jobTitle: "変更前の役職",
  extension: "147-258",
};
const AFTER = {
  email: "TestUser_Info_changed@example.com",
  jobTitle: "変更後の役職",
  extension: "369-478",
};

let admin: string;
let owner: string;
let member: string;
let target: string;
let inactive: string;
let logs: string[];

async function sessionFor(id: string, age: number | null = 0) {
  const now = Date.now();
  const { id: sessionId, token } = await insertSession(id, {
    createdAt: new Date(now).toISOString(),
  });
  if (age !== null) {
    await env.DB.prepare(
      "UPDATE sessions SET reauthenticated_at = ? WHERE id = ?",
    )
      .bind(new Date(now - age).toISOString(), sessionId)
      .run();
  }
  return token;
}

function patch(
  id: string,
  token: string | undefined,
  body: unknown,
  origin = ORIGIN,
) {
  const headers = new Headers({
    Origin: origin,
    "CF-Connecting-IP": TEST_IP,
    "Content-Type": "application/json",
    "X-Request-Id": `${AUTH_TRACE_PREFIX}${crypto.randomUUID()}`,
  });
  if (token !== undefined) headers.set("Cookie", `${SESSION_COOKIE}=${token}`);
  return app.request(
    `${BASE}/${id}`,
    { method: "PATCH", headers, body: JSON.stringify(body) },
    env,
  );
}

function saved(id: string) {
  return env.DB.prepare(
    `SELECT email, email_normalized, email_verified_by, email_verified_at,
       job_title, extension FROM users WHERE id = ?`,
  )
    .bind(id)
    .first();
}

async function audits() {
  const { results } = await env.DB.prepare(
    "SELECT * FROM audit_logs WHERE action = 'account.info_change' ORDER BY id",
  ).all<{ detail: string; occurred_at: string }>();
  return results;
}

beforeEach(async () => {
  logs = [];
  const capture = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  const { id: departmentId } =
    await insertDepartmentWithChannels("221社員情報");
  admin = await insertUser("testuser_info_admin", departmentId);
  owner = await insertUser("testuser_info_owner", departmentId);
  member = await insertUser("testuser_info_member", departmentId);
  target = await insertUser("testuser_info_target", departmentId);
  inactive = await insertUser("testuser_info_inactive", departmentId, {
    isActive: false,
  });
  await env.DB.prepare(
    "UPDATE users SET must_change_password = 0 WHERE login_id LIKE 'testuser!_info!_%' ESCAPE '!'",
  ).run();
  await env.DB.prepare(
    "UPDATE users SET job_title = ?, extension = ? WHERE id = ?",
  )
    .bind(BEFORE.jobTitle, BEFORE.extension, target)
    .run();
  await makeGlobalAdmin(admin);
  await makeOwner(owner, departmentId);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAuthTestData();
  await cleanupDepartmentTestData();
});

describe("#221 社員情報の変更 API", () => {
  it("#221 AC-1a・AC-1b T-1・T-3: 役職と内線を保存し、メールの確認情報を維持する", async () => {
    const before = await saved(target);
    const res = await patch(target, await sessionFor(admin), {
      jobTitle: AFTER.jobTitle,
      extension: AFTER.extension,
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).toBe("");
    expect(await saved(target)).toEqual({
      ...before,
      job_title: AFTER.jobTitle,
      extension: AFTER.extension,
    });
    expect((await audits()).map((row) => JSON.parse(row.detail))).toEqual([
      { changedFields: "extension,jobTitle" },
    ]);
  });

  it("#221 AC-1b・AC-2 T-2・T-12・T-21: メールの確認者と確認日時を更新し、監査とログに個人情報を残さない", async () => {
    const start = Date.now();
    const res = await patch(target, await sessionFor(admin), {
      ...AFTER,
      emailConfirmed: true,
    });
    expect(res.status).toBe(204);
    const row = await saved(target);
    expect(row).toMatchObject({
      email: AFTER.email,
      email_normalized: "testuser_info_changed@example.com",
      email_verified_by: admin,
    });
    expect(Date.parse(String(row?.email_verified_at))).toBeGreaterThanOrEqual(
      start,
    );
    const entries = await audits();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actor_id: admin,
      target_id: target,
      target_type: "user",
      result: "success",
      trace_id: expect.stringMatching(AUTH_TRACE_PREFIX),
    });
    expect(Number.isFinite(Date.parse(entries[0]?.occurred_at ?? ""))).toBe(
      true,
    );
    expect(JSON.parse(entries[0]?.detail ?? "")).toEqual({
      changedFields: "email,extension,jobTitle",
      emailVerification: "admin",
    });
    for (const value of [...Object.values(BEFORE), ...Object.values(AFTER)]) {
      expect(JSON.stringify(entries)).not.toContain(value);
      expect(logs.join("\n")).not.toContain(value);
    }
  });

  const emailAt254 = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`;

  it.each([
    [{ email: AFTER.email }, "emailConfirmed"],
    [{ email: AFTER.email, emailConfirmed: false }, "emailConfirmed"],
    [{ emailConfirmed: true }, "emailConfirmed"],
    [{ email: `a${emailAt254}`, emailConfirmed: true }, "email"],
    [{ email: "testuser_info_invalid", emailConfirmed: true }, "email"],
    [{ email: null, emailConfirmed: true }, "email"],
    [{ extension: "12345678901" }, "extension"],
    [{ extension: "abc" }, "extension"],
    [{ extension: "" }, "extension"],
    [{ jobTitle: "役".repeat(31) }, "jobTitle"],
    [{ jobTitle: "役職\t" }, "jobTitle"],
    [{ jobTitle: " " }, "jobTitle"],
    [{}, undefined],
    [{ jobTitle: AFTER.jobTitle, unknown: true }, undefined],
  ])(
    "#221 AC-1b・AC-1c T-4・T-5: 不正な本文を 422 で拒否する (%j)",
    async (body, field) => {
      const before = await saved(target);
      const res = await patch(target, await sessionFor(admin), body);
      expect(res.status).toBe(422);
      const error = await res.json();
      expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
      if (field !== undefined) expect(error).toMatchObject({ fields: [field] });
      expect(await saved(target)).toEqual(before);
      expect(await audits()).toHaveLength(0);
    },
  );

  it("#221 AC-1c T-5: 上限の文字数を許し、役職と内線を空にできる", async () => {
    expect(emailAt254).toHaveLength(254);
    const token = await sessionFor(admin);
    const jobTitle = "役".repeat(30);
    expect(
      (
        await patch(target, token, {
          email: emailAt254,
          emailConfirmed: true,
          jobTitle,
          extension: "1234-56789",
        })
      ).status,
    ).toBe(204);
    expect(await saved(target)).toMatchObject({
      email: emailAt254,
      job_title: jobTitle,
      extension: "1234-56789",
    });
    expect(
      (await patch(target, token, { jobTitle: null, extension: null })).status,
    ).toBe(204);
    expect(await saved(target)).toMatchObject({
      email: emailAt254,
      job_title: null,
      extension: null,
    });
  });

  it("#221 AC-1a T-6: すべて同じ値なら項目名を含む 422 を返して監査を追加しない", async () => {
    const res = await patch(target, await sessionFor(admin), {
      email: BEFORE.email,
      emailConfirmed: true,
      extension: BEFORE.extension,
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: ["email", "extension"],
      message: "変更された項目がありません",
    });
    expect(await audits()).toHaveLength(0);
  });

  it.each(["オーナー", "一般社員"])(
    "#221 AC-1a T-7・T-8: %sの正しい要求と不正な要求を同じ 403 で拒否する",
    async (role) => {
      const actorId = role === "オーナー" ? owner : member;
      const token = await sessionFor(actorId);
      const before = await Promise.all([saved(actorId), saved(target)]);
      const results = [];
      const missing = testId("MISSING");
      for (const id of [actorId, target, missing]) {
        for (const body of [
          { jobTitle: AFTER.jobTitle },
          {
            email: AFTER.email,
            extension: AFTER.extension,
            jobTitle: AFTER.jobTitle,
            emailConfirmed: false,
          },
        ]) {
          const res = await patch(id, token, body);
          expect(res.status).toBe(403);
          const payload = await res.json();
          expect(payload).toMatchObject({ code: "FORBIDDEN" });
          results.push(payload);
        }
      }
      for (const payload of results) expect(payload).toEqual(results[0]);
      expect(await Promise.all([saved(actorId), saved(target)])).toEqual(
        before,
      );
      expect(await audits()).toHaveLength(0);
      const notFound = await patch(missing, await sessionFor(admin), {
        jobTitle: AFTER.jobTitle,
      });
      expect(notFound.status).toBe(404);
      expect(await notFound.json()).toMatchObject({
        code: "NOT_FOUND",
        message: "アカウントが見つかりません",
      });
    },
  );

  it("#221 AC-1a T-7: セッションが無ければ 401、許可されない送信元は 403", async () => {
    const body = { jobTitle: AFTER.jobTitle };
    expect((await patch(target, undefined, body)).status).toBe(401);
    const denied = await patch(
      target,
      await sessionFor(admin),
      body,
      ORIGIN_OTHER,
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
  });

  it("#221 AC-1 T-5: 空の本文を対象の検索より先に拒否する", async () => {
    const res = await patch(testId("MISSING"), await sessionFor(admin), {});
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it.each([null, REAUTH_VALIDITY_MS + 1000])(
    "#221 AC-1d T-9: 再認証が無効なら 403、入力も不正なら先に 422 (%s)",
    async (age) => {
      const token = await sessionFor(admin, age);
      const before = await saved(target);
      const res = await patch(target, token, { jobTitle: AFTER.jobTitle });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "REAUTH_REQUIRED" });
      expect((await patch(target, token, { extension: "xyz" })).status).toBe(
        422,
      );
      expect(await saved(target)).toEqual(before);
      expect(await audits()).toHaveLength(0);
    },
  );

  it("#221 AC-1e T-10: 無効な社員は 409 で、情報も監査も変わらない", async () => {
    const before = await saved(inactive);
    const res = await patch(inactive, await sessionFor(admin), {
      jobTitle: AFTER.jobTitle,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "CONFLICT",
      reason: "inactive",
      message: "無効な社員の情報は変更できません",
    });
    expect(await saved(inactive)).toEqual(before);
    expect(await audits()).toHaveLength(0);
  });

  it("#221 AC-1b・AC-2 T-11・T-21: 大小文字を含む重複を拒否し、失敗時にもログと応答に個人情報を出さない", async () => {
    const before = await saved(target);
    const adminToken = await sessionFor(admin);
    const deniedToken = await sessionFor(owner);
    const taken = "TestUser_Info_Member@example.com";
    const invalid = { ...AFTER, emailConfirmed: false };
    const responses = [
      await patch(target, adminToken, {
        ...AFTER,
        email: taken,
        emailConfirmed: true,
      }),
      await patch(target, adminToken, invalid),
      await patch(target, deniedToken, invalid),
    ];
    expect(responses.map((res) => res.status)).toEqual([409, 422, 403]);
    const payloads = await Promise.all(responses.map((res) => res.json()));
    expect(payloads[0]).toMatchObject({
      code: "CONFLICT",
      reason: "email_taken",
      fields: ["email"],
    });
    for (const value of [
      ...Object.values(BEFORE),
      ...Object.values(AFTER),
      taken,
      taken.toLowerCase(),
    ]) {
      expect(JSON.stringify(payloads)).not.toContain(value);
      expect(logs.join("\n")).not.toContain(value);
    }
    expect(await saved(target)).toEqual(before);
    expect(await audits()).toHaveLength(0);
  });

  it("#221 AC-1a・AC-1b T-13: 全体管理者は本人の連絡先を変更でき、大小文字だけの変更も保存できる", async () => {
    const email = "TestUser_Info_Admin@example.com";
    const res = await patch(admin, await sessionFor(admin), {
      ...AFTER,
      email,
      emailConfirmed: true,
    });
    expect(res.status).toBe(204);
    expect(await saved(admin)).toMatchObject({
      email,
      email_normalized: "testuser_info_admin@example.com",
      email_verified_by: admin,
      job_title: AFTER.jobTitle,
      extension: AFTER.extension,
    });
  });
});
