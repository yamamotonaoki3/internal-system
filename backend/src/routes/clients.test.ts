// #192: 5-7 の管理 API を実際のアプリ入口と隔離 D1 で検証する。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_TRACE_PREFIX,
  SESSION_COOKIE,
  TEST_IP,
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
} from "../../test/role-fixtures";
import { loadConfig } from "../config";
import { app } from "../index";
import { ROLE_IDS } from "../lib/permissions";
import {
  cleanupCodeChangeData,
  codeChangeAudits,
  codeClientSnapshot,
  insertCodeClient,
} from "../../test/client-code-change-fixtures";
import {
  insertCase,
  setCaseNumberSequence,
} from "../../test/case-approval-fixtures";

const ORIGIN = loadConfig(env).allowedOrigins[0] ?? "";
const BASE = "/api/admin/clients";
const valid = { code: "ABC", name: "[UNIT_TEST]取引先A" };
let throttleKey: string;
let adminToken: string;
let ownerToken: string;
let memberToken: string;
const createdIds = new Set<string>();

async function clientCounts() {
  const counts = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM clients) AS clients, (SELECT COUNT(*) FROM audit_logs WHERE target_type = 'client') AS audits",
  ).first<{ clients: number; audits: number }>();
  if (counts === null) throw new Error("取引先と監査の件数を読めませんでした");
  return counts;
}

async function request(
  method: string,
  path: string,
  options: {
    token?: string;
    body?: unknown;
    origin?: string;
    traceId?: string;
  } = {},
) {
  const headers: Record<string, string> = {
    Origin: options.origin ?? ORIGIN,
    "CF-Connecting-IP": TEST_IP,
    "X-Request-Id":
      options.traceId ?? `${AUTH_TRACE_PREFIX}${crypto.randomUUID()}`,
  };
  if (options.token) headers.Cookie = `${SESSION_COOKIE}=${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await app.request(
    path,
    {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    {
      ...env,
      LOGIN_THROTTLE_KEY: throttleKey,
      SETUP_TOKEN: newSetupToken(),
      PII_ENCRYPTION_KEY: newPiiKey(),
    } as unknown as Env,
  );
  if (method === "POST" && path === BASE && response.status === 201) {
    const dto = (await response.clone().json()) as { id?: unknown };
    if (typeof dto.id === "string") createdIds.add(dto.id);
  }
  return response;
}

beforeEach(async () => {
  throttleKey = newThrottleKey();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const department = await insertDepartment("取引先テスト部署");
  const admin = await insertUser("testuser_client_admin", department);
  const owner = await insertUser("testuser_client_owner", department);
  const member = await insertUser("testuser_client_member", department);
  await env.DB.prepare(
    "UPDATE users SET must_change_password = 0 WHERE id IN (?, ?, ?)",
  )
    .bind(admin, owner, member)
    .run();
  await insertAssignment(admin, ROLE_IDS.globalAdmin, "company", null);
  await insertAssignment(owner, ROLE_IDS.owner, "department", department);
  await insertAssignment(member, ROLE_IDS.member, "company", null);
  const now = new Date().toISOString();
  adminToken = (await insertSession(admin, { createdAt: now })).token;
  ownerToken = (await insertSession(owner, { createdAt: now })).token;
  memberToken = (await insertSession(member, { createdAt: now })).token;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupCodeChangeData();
  await cleanupAuthTestData();
  for (const id of createdIds) {
    await env.DB.prepare("DELETE FROM audit_logs WHERE target_id = ?")
      .bind(id)
      .run();
    await env.DB.prepare("DELETE FROM clients WHERE id = ?").bind(id).run();
  }
  createdIds.clear();
  await cleanupRoleTestData();
});

describe("#410 コード変更のAPI契約", () => {
  const patchCode = (id: string, body: unknown = { code: "QWB", version: 1 }) =>
    request("PATCH", `${BASE}/${id}/code`, { token: adminToken, body });
  async function actorId() {
    const row = await env.DB.prepare(
      "SELECT id FROM users WHERE login_id = 'testuser_client_admin'",
    ).first<{ id: string }>();
    if (!row) throw new Error("テストの操作者がありません");
    return row.id;
  }
  it.each([true, false])(
    "#410 AC-1・AC-4: B-1 有効状態 %s のコード変更は基本DTOと版を返し、一覧と監査に反映する",
    async (active) => {
      const client = await insertCodeClient("QWA", active);
      const traceId = `${AUTH_TRACE_PREFIX}unit_test_410_code`;
      const response = await request("PATCH", `${BASE}/${client.id}/code`, {
        token: adminToken,
        traceId,
        body: { code: "QWB", version: 1 },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        ...client,
        code: "QWB",
        version: 2,
      });
      const listed = await request("GET", `${BASE}?q=UNIT_TEST_410`, {
        token: adminToken,
      });
      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual({
        items: [{ ...client, code: "QWB", version: 2, codeLock: null }],
        nextCursor: null,
      });
      const audits = await codeChangeAudits(client.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actor_id: await actorId(),
        trace_id: traceId,
        action: "client.code_change",
        target_id: client.id,
        target_type: "client",
        result: "success",
      });
    },
  );

  it.each(["参照", "過年度"])(
    "#410 AC-2: B-2 %s の禁止理由・欄・文言の409を返し、行と監査を保つ",
    async (kind) => {
      const client = await insertCodeClient();
      if (kind === "参照")
        await insertCase({
          clientId: client.id,
          caseNumber: "QWA-261202-0001",
          title: "[UNIT_TEST_410]参照",
          createdBy: await actorId(),
        });
      else await setCaseNumberSequence(client.id, 2025, 1);
      const before = await codeClientSnapshot(client.id);
      const response = await patchCode(client.id);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "CONFLICT",
        message:
          kind === "参照"
            ? "この取引先は案件で使われているため、コードは変更できません"
            : "この取引先で案件番号を発行したことがあるため、コードは変更できません",
        reason: kind === "参照" ? "client_in_use" : "case_number_issued",
        fields: ["code"],
      });
      expect(await codeClientSnapshot(client.id)).toEqual(before);
    },
  );

  it("#410 AC-2: B-3 INT自体の変更は予約の409、INTへの変更は重複の409", async () => {
    const internal = await env.DB.prepare(
      "SELECT id, version FROM clients WHERE code = 'INT'",
    ).first<{ id: string; version: number }>();
    expect(internal).not.toBeNull();
    const reserved = await patchCode(internal!.id, {
      code: "QWB",
      version: internal!.version,
    });
    expect(reserved.status).toBe(409);
    expect(await reserved.json()).toEqual({
      code: "CONFLICT",
      message: "社内の取引先（INT）のコードは変更できません",
      reason: "reserved_code",
      fields: ["code"],
    });
    const client = await insertCodeClient();
    const duplicate = await patchCode(client.id, { code: "INT", version: 1 });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({
      code: "CONFLICT",
      message:
        "同じ取引先コードの取引先があります。別のコードを入力してください",
      fields: ["code"],
    });
  });

  it("#410 AC-2: B-4 版の409に理由・欄を付けず、不存在は404、不正IDは422", async () => {
    const client = await insertCodeClient();
    const before = await codeClientSnapshot(client.id);
    const stale = await patchCode(client.id, { code: "QWB", version: 2 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({
      code: "CONFLICT",
      message: "他の人が先に更新しました。読み込み直してください",
    });
    const missing = await patchCode("00000000000000000000000410");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      code: "NOT_FOUND",
      message: "取引先が見つかりません",
    });
    const invalid = await patchCode("not-an-id");
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: ["id"],
    });
    expect(await codeClientSnapshot(client.id)).toEqual(before);
  });

  it.each([
    { label: "小文字", body: { code: "abc", version: 1 } },
    { label: "2文字", body: { code: "AB", version: 1 } },
    { label: "4文字", body: { code: "ABCD", version: 1 } },
    { label: "数字", body: { code: "AB1", version: 1 } },
    { label: "形式外の文字", body: { code: "' OR 1=1 --", version: 1 } },
    { label: "余分な項目", body: { code: "QWB", version: 1, active: true } },
    { label: "版なし", body: { code: "QWB" } },
    { label: "ゼロの版", body: { code: "QWB", version: 0 } },
    { label: "小数の版", body: { code: "QWB", version: 1.5 } },
  ])("#410 AC-2: B-5 $label は422で行も監査も変えない", async ({ body }) => {
    const client = await insertCodeClient();
    const before = await codeClientSnapshot(client.id);
    const response = await patchCode(client.id, body);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await codeClientSnapshot(client.id)).toEqual(before);
  });

  it("#410 AC-2・AC-4: B-9 codeLockは管理一覧だけに含み、社員・候補・更新の応答に含まない", async () => {
    const free = await insertCodeClient();
    const inactive = await insertCodeClient("QWC", false);
    const used = await insertCodeClient("QWD");
    const issued = await insertCodeClient("QWE");
    await insertCase({
      clientId: used.id,
      caseNumber: "QWD-261202-0001",
      title: "[UNIT_TEST_410]使用中",
      createdBy: await actorId(),
    });
    await setCaseNumberSequence(issued.id, 2025, 1);
    const response = await request("GET", `${BASE}?limit=100`, {
      token: adminToken,
    });
    expect(response.status).toBe(200);
    const admin = (await response.json()) as {
      items: Record<string, unknown>[];
    };
    for (const [id, lock] of [
      [free.id, null],
      [inactive.id, null],
      [used.id, "in_use"],
      [issued.id, "number_issued"],
    ] as const)
      expect(admin.items.find((c) => c.id === id)).toHaveProperty(
        "codeLock",
        lock,
      );
    expect(admin.items.find((c) => c.code === "INT")).toHaveProperty(
      "codeLock",
      "reserved",
    );
    for (const token of [ownerToken, memberToken]) {
      for (const path of ["/api/clients", "/api/clients/candidates"]) {
        const listed = await request("GET", path, { token });
        expect(listed.status).toBe(200);
        const body = (await listed.json()) as {
          items: Record<string, unknown>[];
        };
        expect(body.items.length).toBeGreaterThan(0);
        for (const item of body.items)
          expect(item).not.toHaveProperty("codeLock");
      }
    }
    const created = await request("POST", BASE, {
      token: adminToken,
      body: { code: "QWF", name: "[UNIT_TEST_410]登録" },
    });
    expect(created.status).toBe(201);
    expect(await created.json()).not.toHaveProperty("codeLock");
    const renamed = await request("PATCH", `${BASE}/${free.id}`, {
      token: adminToken,
      body: { name: "[UNIT_TEST_410]改名", version: 1 },
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).not.toHaveProperty("codeLock");
    const changed = await patchCode(free.id, { code: "QWB", version: 2 });
    expect(changed.status).toBe(200);
    expect(await changed.json()).not.toHaveProperty("codeLock");
    const deactivated = await request("PATCH", `${BASE}/${free.id}/status`, {
      token: adminToken,
      body: { active: false, version: 3 },
    });
    expect(deactivated.status).toBe(200);
    expect(await deactivated.json()).not.toHaveProperty("codeLock");
  });
});

describe("#412 AC-3: 重複した入力欄の API 契約", () => {
  it("#412 AC-3: 登録でコードが重複すると、409 CONFLICT で fields は code だけ", async () => {
    const created = await request("POST", BASE, {
      token: adminToken,
      body: { code: "QAA", name: "[UNIT_TEST_412]CodeOriginal" },
    });
    expect(created.status).toBe(201);
    const before = await clientCounts();
    const response = await request("POST", BASE, {
      token: adminToken,
      body: { code: "QAA", name: "[UNIT_TEST_412]CodeOther" },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "CONFLICT",
      message:
        "同じ取引先コードの取引先があります。別のコードを入力してください",
      fields: ["code"],
    });
    expect(await clientCounts()).toEqual(before);
  });

  it("#412 AC-3: 登録で名前が重複すると、409 CONFLICT で fields は name だけ", async () => {
    const created = await request("POST", BASE, {
      token: adminToken,
      body: { code: "QAA", name: "[UNIT_TEST_412]Alpha" },
    });
    expect(created.status).toBe(201);
    const before = await clientCounts();
    const response = await request("POST", BASE, {
      token: adminToken,
      body: { code: "QAB", name: "  [unit_test_412]aLPHA  " },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "CONFLICT",
      message: "同じ名前の取引先があります。別の名前を入力してください",
      fields: ["name"],
    });
    expect(await clientCounts()).toEqual(before);
  });

  it("#412 AC-3: 予約コード INT で登録すると、fields は code", async () => {
    const before = await clientCounts();
    const response = await request("POST", BASE, {
      token: adminToken,
      body: { code: "INT", name: "[UNIT_TEST_412]Reserved" },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "CONFLICT",
      message:
        "同じ取引先コードの取引先があります。別のコードを入力してください",
      fields: ["code"],
    });
    expect(await clientCounts()).toEqual(before);
  });

  it("#412 AC-3: 名前の変更で名前が重複すると、fields は name", async () => {
    const firstResponse = await request("POST", BASE, {
      token: adminToken,
      body: { code: "QAA", name: "[UNIT_TEST_412]Original" },
    });
    const otherResponse = await request("POST", BASE, {
      token: adminToken,
      body: { code: "QAB", name: "[UNIT_TEST_412]Other" },
    });
    expect(firstResponse.status).toBe(201);
    expect(otherResponse.status).toBe(201);
    const first = (await firstResponse.json()) as {
      id: string;
      version: number;
    };
    const countsBefore = await clientCounts();
    const stateBefore = await env.DB.prepare(
      "SELECT name, name_normalized, version FROM clients WHERE id = ?",
    )
      .bind(first.id)
      .first();
    expect(stateBefore).not.toBeNull();
    const response = await request("PATCH", `${BASE}/${first.id}`, {
      token: adminToken,
      body: { name: "[UNIT_TEST_412]Other", version: first.version },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "CONFLICT",
      message: "同じ名前の取引先があります。別の名前を入力してください",
      fields: ["name"],
    });
    expect(
      await env.DB.prepare(
        "SELECT name, name_normalized, version FROM clients WHERE id = ?",
      )
        .bind(first.id)
        .first(),
    ).toEqual(stateBefore);
    expect(await clientCounts()).toEqual(countsBefore);
  });

  it("#412 AC-3: コードと名前の両方が重複すると、既知の欄が 1 つだけ返る", async () => {
    const body = { code: "QAA", name: "[UNIT_TEST_412]Both" };
    expect(
      (await request("POST", BASE, { token: adminToken, body })).status,
    ).toBe(201);
    const before = await clientCounts();
    const response = await request("POST", BASE, { token: adminToken, body });
    expect(response.status).toBe(409);
    const conflict = (await response.json()) as {
      code: string;
      fields?: string[];
    };
    expect(conflict.code).toBe("CONFLICT");
    expect(conflict.fields).toHaveLength(1);
    expect(["code", "name"]).toContain(conflict.fields?.[0]);
    expect(await clientCounts()).toEqual(before);
  });

  it("#412 AC-3: 無効な取引先と同じコード・名前の登録も、正しい欄の 409", async () => {
    const created = await request("POST", BASE, {
      token: adminToken,
      body: { code: "QAA", name: "[UNIT_TEST_412]Inactive" },
    });
    expect(created.status).toBe(201);
    const first = (await created.json()) as { id: string; version: number };
    expect(
      (
        await request("PATCH", `${BASE}/${first.id}/status`, {
          token: adminToken,
          body: { active: false, version: first.version },
        })
      ).status,
    ).toBe(200);
    const before = await clientCounts();
    for (const item of [
      {
        input: { code: "QAA", name: "[UNIT_TEST_412]Another" },
        field: "code",
        message:
          "同じ取引先コードの取引先があります。別のコードを入力してください",
      },
      {
        input: { code: "QAB", name: "[UNIT_TEST_412]Inactive" },
        field: "name",
        message: "同じ名前の取引先があります。別の名前を入力してください",
      },
    ]) {
      const response = await request("POST", BASE, {
        token: adminToken,
        body: item.input,
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "CONFLICT",
        message: item.message,
        fields: [item.field],
      });
      expect(await clientCounts()).toEqual(before);
    }
  });
});

describe("#192 取引先管理 API", () => {
  it("#192 AC-1（5-7 AC-1）: 未認証の登録は401で何も登録しない", async () => {
    const response = await request("POST", BASE, { body: valid });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "UNAUTHENTICATED" });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });

  it.each([
    ["オーナー", () => ownerToken],
    ["一般社員", () => memberToken],
  ])("#192 AC-1（5-7 AC-1）: %sは登録できず403", async (_label, token) => {
    const response = await request("POST", BASE, {
      token: token(),
      body: valid,
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
  });

  it("#192 AC-1（5-7 AC-1）: 許可外Originの登録は403", async () => {
    const response = await request("POST", BASE, {
      token: adminToken,
      body: valid,
      origin: "https://origin.invalid",
    });
    expect(response.status).toBe(403);
  });

  it("#192 AC-2（5-7 AC-2・AC-6）: 英大文字3文字のコードと1文字の名前を登録できる", async () => {
    const response = await request("POST", BASE, {
      token: adminToken,
      body: { code: "ABC", name: "A" },
    });
    expect(response.status).toBe(201);
  });

  it.each([
    ["2文字", "AB"],
    ["4文字", "ABCD"],
    ["小文字", "AbC"],
    ["数字", "AB1"],
  ])("#192 AC-2（5-7 AC-2）: コード%sは422", async (_label, code) => {
    const response = await request("POST", BASE, {
      token: adminToken,
      body: { code, name: valid.name },
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: ["code"],
    });
  });

  it.each([
    ["空", ""],
    ["空白のみ", "   "],
    ["51文字", "A".repeat(51)],
  ])("#192 AC-2（5-7 AC-6）: 名前%sは422", async (_label, name) => {
    const response = await request("POST", BASE, {
      token: adminToken,
      body: { code: "ABC", name },
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: ["name"],
    });
  });

  it("#192 AC-2（5-7 AC-6）: 50文字の名前を登録できる", async () => {
    const response = await request("POST", BASE, {
      token: adminToken,
      body: { code: "ABC", name: "A".repeat(50) },
    });
    expect(response.status).toBe(201);
  });

  it("#192 AC-2（5-7 AC-7）: 前後空白と大小文字だけが違う名前は重複409", async () => {
    expect(
      (
        await request("POST", BASE, {
          token: adminToken,
          body: { code: "ABC", name: " Sample " },
        })
      ).status,
    ).toBe(201);
    const response = await request("POST", BASE, {
      token: adminToken,
      body: { code: "DEF", name: "sample" },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "CONFLICT" });
  });

  it("#192 AC-3（5-7 AC-3）: 名前変更にcodeを混ぜると422でコードを変更しない", async () => {
    const created = await request("POST", BASE, {
      token: adminToken,
      body: valid,
    });
    expect(created.status).toBe(201);
    const client = (await created.json()) as { id: string; version: number };
    const response = await request("PATCH", `${BASE}/${client.id}`, {
      token: adminToken,
      body: { name: "変更後", version: client.version, code: "DEF" },
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: ["code"],
    });
  });

  it("#192 AC-4（5-7 AC-10）: INTの無効化は拒否する", async () => {
    const list = await request("GET", BASE, { token: adminToken });
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      items: { id: string; code: string; version: number }[];
    };
    const internal = body.items.find((client) => client.code === "INT");
    expect(internal).toBeDefined();
    const response = await request("PATCH", `${BASE}/${internal!.id}/status`, {
      token: adminToken,
      body: { active: false, version: internal!.version },
    });
    expect(response.status).toBe(409);
  });
});

describe("#192 取引先の読取契約", () => {
  it("#192 AC-2・AC-3（5-7 AC-2・AC-3）: 登録は管理DTOを返し、改名はコード不変で版を進める", async () => {
    const created = await request("POST", BASE, {
      token: adminToken,
      body: valid,
    });
    expect(created.status).toBe(201);
    const first = (await created.json()) as {
      id: string;
      code: string;
      name: string;
      active: boolean;
      version: number;
    };
    expect(first).toEqual({
      id: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/),
      code: "ABC",
      name: valid.name,
      active: true,
      version: 1,
    });
    const changed = await request("PATCH", `${BASE}/${first.id}`, {
      token: adminToken,
      body: { name: "[UNIT_TEST]改名後", version: 1 },
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({
      ...first,
      name: "[UNIT_TEST]改名後",
      version: 2,
    });
  });

  it("#192 AC-1・AC-6（5-7 AC-1・AC-4）: 社員の一覧には無効行もあり、申請候補には有効行だけがある", async () => {
    const created = await request("POST", BASE, {
      token: adminToken,
      body: valid,
    });
    expect(created.status).toBe(201);
    const first = (await created.json()) as {
      id: string;
      code: string;
      name: string;
      active: boolean;
      version: number;
    };
    const deactivated = await request("PATCH", `${BASE}/${first.id}/status`, {
      token: adminToken,
      body: { active: false, version: first.version },
    });
    expect(deactivated.status).toBe(200);
    expect(await deactivated.json()).toEqual({
      ...first,
      active: false,
      version: 2,
    });

    const visible = await request("GET", "/api/clients", {
      token: memberToken,
    });
    expect(visible.status).toBe(200);
    const visibleBody = (await visible.json()) as {
      items: { id: string; code: string; name: string; active: boolean }[];
      nextCursor: string | null;
    };
    expect(visibleBody).toEqual({
      items: expect.arrayContaining([
        { id: first.id, code: first.code, name: first.name, active: false },
      ]),
      nextCursor: null,
    });

    const candidates = await request("GET", "/api/clients/candidates", {
      token: memberToken,
    });
    expect(candidates.status).toBe(200);
    const candidateBody = (await candidates.json()) as {
      items: { id: string; code: string; name: string }[];
      nextCursor: string | null;
    };
    expect(candidateBody.items).not.toContainEqual({
      id: first.id,
      code: first.code,
      name: first.name,
    });
    expect(candidateBody.items).toContainEqual({
      id: expect.any(String),
      code: "INT",
      name: expect.any(String),
    });
  });
  it("#192 AC-2・AC-3・AC-4・AC-8: 成功した登録・改名・無効化の監査に主体と追跡IDと版を記録する", async () => {
    const created = await request("POST", BASE, {
      token: adminToken,
      body: valid,
    });
    expect(created.status).toBe(201);
    const first = (await created.json()) as { id: string; version: number };
    const renamed = await request("PATCH", BASE + "/" + first.id, {
      token: adminToken,
      body: { name: "[UNIT_TEST]監査後の名前", version: first.version },
    });
    expect(renamed.status).toBe(200);
    const second = (await renamed.json()) as { version: number };
    const deactivated = await request(
      "PATCH",
      BASE + "/" + first.id + "/status",
      {
        token: adminToken,
        body: { active: false, version: second.version },
      },
    );
    expect(deactivated.status).toBe(200);
    const rows = await env.DB.prepare(
      "SELECT action, actor_id AS actorId, target_type AS targetType, target_id AS targetId, result, trace_id AS traceId, detail FROM audit_logs WHERE target_id = ? AND action IN ('client.create', 'client.rename', 'client.deactivate')",
    )
      .bind(first.id)
      .all<{
        action: string;
        actorId: string | null;
        targetType: string;
        targetId: string | null;
        result: string;
        traceId: string;
        detail: string | null;
      }>();
    expect(rows.results).toHaveLength(3);
    const byAction = new Map(rows.results.map((row) => [row.action, row]));
    for (const action of [
      "client.create",
      "client.rename",
      "client.deactivate",
    ]) {
      expect(byAction.get(action)).toMatchObject({
        action,
        actorId: expect.any(String),
        targetType: "client",
        targetId: first.id,
        result: "success",
        traceId: expect.stringContaining(AUTH_TRACE_PREFIX),
      });
    }
    expect(new Set(rows.results.map((row) => row.actorId)).size).toBe(1);
    expect(new Set(rows.results.map((row) => row.traceId)).size).toBe(3);
    expect(
      JSON.parse(byAction.get("client.rename")?.detail ?? "{}"),
    ).toMatchObject({
      previousVersion: 1,
      nextVersion: 2,
    });
    expect(
      JSON.parse(byAction.get("client.deactivate")?.detail ?? "{}"),
    ).toMatchObject({
      previousVersion: 2,
      nextVersion: 3,
    });
    const auditContent = JSON.stringify(rows.results);
    expect(auditContent).not.toContain(valid.name);
    expect(auditContent).not.toContain("[UNIT_TEST]監査後の名前");
    expect(auditContent).not.toContain(adminToken);
  });
});
