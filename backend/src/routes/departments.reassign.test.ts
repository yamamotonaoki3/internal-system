import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiRequest, insertReadyUser } from "../../test/api-request";
import { archiveCaseRoom } from "../../test/case-archive-fixtures";
import { cleanupCaseTestData, seedCase } from "../../test/case-fixtures";
import {
  insertCaseRequest,
  insertClient,
  requestDepartments,
  setDepartmentActive,
} from "../../test/case-request-fixtures";
import { sessionFor } from "../../test/channel-request-fixtures";
import {
  insertDepartmentWithChannels,
  departmentSnapshot,
  makeGlobalAdmin,
  makeOwner,
} from "../../test/department-fixtures";
import { testId } from "../../test/role-fixtures";
import { encodeCursor } from "../lib/cursor";
import { newUlid } from "../lib/ulid";

let world: Awaited<ReturnType<typeof setup>>;

async function setup() {
  const source = await insertDepartmentWithChannels("元部署154c", {
    version: 3,
  });
  const destination = await insertDepartmentWithChannels("行き先154c");
  const inactive = await insertDepartmentWithChannels("無効部署154c", {
    isActive: false,
  });
  const admin = await insertReadyUser("testuser_154c_admin", destination.id);
  await makeGlobalAdmin(admin.userId);
  const oldOwner = await insertReadyUser("testuser_154c_old_owner", source.id);
  const newOwner = await insertReadyUser(
    "testuser_154c_new_owner",
    destination.id,
  );
  await makeOwner(oldOwner.userId, source.id);
  await makeOwner(newOwner.userId, destination.id);
  const requester = await insertReadyUser(
    "testuser_154c_requester",
    destination.id,
  );
  const token = await sessionFor(admin.userId);
  const client = await insertClient("付け替え154c", { code: "QZD" });
  const base = `/api/admin/departments/${source.id}`;
  return {
    source,
    destination,
    inactive,
    admin,
    oldOwner,
    newOwner,
    requester,
    token,
    client,
    base,
  };
}

function targets(query = "", token = world.token) {
  return apiRequest("GET", `${world.base}/reassignment-targets${query}`, {
    token,
  });
}

async function input(expectedCaseCount: number, expectedRequestCount: number) {
  const page = await targets();
  expect(page.status).toBe(200);
  const { targetToken } = await page.json<{ targetToken: string }>();
  return {
    toDepartmentId: world.destination.id,
    version: 3,
    expectedCaseCount,
    expectedRequestCount,
    targetToken,
  };
}

function addCase(n: number, departmentIds: string[]) {
  return seedCase({
    n,
    clientId: world.client.id,
    code: world.client.code,
    title: "[UNIT_TEST]案件154c",
    departmentIds,
    createdBy: world.admin.userId,
  });
}

function reassign(body: Record<string, unknown>) {
  return apiRequest("POST", `${world.base}/reassign`, {
    token: world.token,
    body,
  });
}

async function assignments() {
  return {
    departments: await departmentSnapshot(),
    cases: (
      await env.DB.prepare(
        "SELECT case_id, department_id FROM case_departments ORDER BY case_id, department_id",
      ).all()
    ).results,
    requests: (
      await env.DB.prepare(
        "SELECT request_id, department_id FROM case_creation_request_departments ORDER BY request_id, department_id",
      ).all()
    ).results,
  };
}

function addRequest(
  departmentIds: string[],
  status: "pending" | "rejected" = "pending",
) {
  return insertCaseRequest({
    departmentIds,
    status,
    requestedBy: world.requester.userId,
    clientId: world.client.id,
    title: "[UNIT_TEST]申請154c",
  });
}

type Change =
  | "版が古い"
  | "元の部署が無効"
  | "付け替え先が無効"
  | "個別の付け替え先が無効"
  | "案件の件数が違う"
  | "申請の件数が違う"
  | "確認した後に同じ件数で対象が入れ替わった"
  | "対象にない個別指定"
  | "対象がない";

/** 対象を確認した後に起きる変化、または誤った本文を作る */
async function applyChange(
  change: Change,
  body: Record<string, unknown>,
  keptId: string | undefined,
  otherId: string,
) {
  const { source, destination, inactive } = world;
  switch (change) {
    case "版が古い":
      body.version = 2;
      break;
    case "元の部署が無効":
      await setDepartmentActive(source.id, false);
      break;
    case "付け替え先が無効":
      body.toDepartmentId = inactive.id;
      break;
    case "個別の付け替え先が無効":
      body.overrides = [
        { kind: "case", id: keptId, toDepartmentId: inactive.id },
      ];
      break;
    case "案件の件数が違う":
      body.expectedCaseCount = 2;
      break;
    case "申請の件数が違う":
      body.expectedRequestCount = 2;
      break;
    case "確認した後に同じ件数で対象が入れ替わった":
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE case_departments SET department_id = ? WHERE case_id = ?",
        ).bind(destination.id, keptId),
        env.DB.prepare(
          "UPDATE case_departments SET department_id = ? WHERE case_id = ?",
        ).bind(source.id, otherId),
      ]);
      break;
    case "対象にない個別指定":
      body.overrides = [
        { kind: "case", id: otherId, toDepartmentId: destination.id },
      ];
      break;
    case "対象がない":
      break;
  }
}

beforeEach(async () => {
  world = await setup();
});
afterEach(async () => {
  await cleanupCaseTestData();
});

describe("#154 AC-1 付け替えのAPI", () => {
  it("種類・ID順でページ送りし、ページの対象に対応する部署だけを返す", async () => {
    const { source, destination, inactive, client, admin } = world;
    const base = {
      clientId: client.id,
      code: client.code,
      createdBy: admin.userId,
      title: "[UNIT_TEST]案件154c",
    };
    const open = await seedCase({
      ...base,
      n: 1,
      departmentIds: [source.id, inactive.id],
    });
    const closed = await seedCase({
      ...base,
      n: 2,
      departmentIds: [source.id],
      status: "closed",
    });
    await seedCase({ ...base, n: 3, departmentIds: [destination.id] });
    const pending = await addRequest([source.id, destination.id]);
    await addRequest([source.id], "rejected");

    const first = await targets("?limit=2");
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toContain("no-store");
    const page = await first.json<{
      items: unknown[];
      targetToken: string;
      nextCursor: string;
    }>();
    expect(page.items).toEqual([
      {
        kind: "case",
        id: open.id,
        caseNumber: open.caseNumber,
        title: open.title,
        status: "active",
        departments: [
          { id: source.id, name: source.name, isActive: true },
          { id: inactive.id, name: inactive.name, isActive: false },
        ],
      },
      {
        kind: "case",
        id: closed.id,
        caseNumber: closed.caseNumber,
        title: closed.title,
        status: "closed",
        departments: [{ id: source.id, name: source.name, isActive: true }],
      },
    ]);
    expect(page.targetToken).toEqual(expect.any(String));
    expect(page.nextCursor).toEqual(expect.any(String));
    const last = await targets(
      `?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
    );
    expect(last.status).toBe(200);
    expect(await last.json()).toEqual({
      items: [
        {
          kind: "case_request",
          id: pending,
          caseNumber: null,
          title: "[UNIT_TEST]申請154c",
          status: "pending",
          departments: [
            { id: source.id, name: source.name, isActive: true },
            { id: destination.id, name: destination.name, isActive: true },
          ],
        },
      ],
      nextCursor: null,
      targetToken: page.targetToken,
    });
  });

  it("対象の読み取りと付け替えを全体管理者だけに許可し、書き込みには再認証を求める", async () => {
    const body = await input(0, 0);
    const { base, oldOwner, admin } = world;
    for (const [method, suffix] of [
      ["GET", "reassignment-targets"],
      ["POST", "reassign"],
    ] as const) {
      const write = method === "POST" ? { body } : {};
      const path = `${base}/${suffix}`;
      expect((await apiRequest(method, path, write)).status).toBe(401);
      const denied = await apiRequest(method, path, {
        ...write,
        token: oldOwner.token,
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: "FORBIDDEN" });
      expect(
        (
          await apiRequest(
            method,
            `/api/admin/departments/${testId("MISS")}/${suffix}`,
            { ...write, token: world.token },
          )
        ).status,
      ).toBe(404);
    }
    const stale = await apiRequest("POST", `${base}/reassign`, {
      token: await sessionFor(admin.userId, null),
      body,
    });
    expect(stale.status).toBe(403);
    expect(await stale.json()).toMatchObject({ code: "REAUTH_REQUIRED" });
    expect(
      (
        await apiRequest("POST", `${base}/reassign`, {
          token: world.token,
          body,
          origin: "https://example.com",
        })
      ).status,
    ).toBe(403);
  });

  it("本文の誤りと存在しない付け替え先を422で示す", async () => {
    const requestId = await addRequest([world.source.id]);
    const body = await input(0, 1);
    const override = {
      kind: "case_request",
      id: requestId,
      toDepartmentId: world.destination.id,
    };
    const source = "元の部署以外を選んでください";
    const missing = "付け替え先の部署が見つかりません";
    const rows = "行ごとの付け替え先を確かめてください";
    const invalid = "入力内容を確かめてください";
    for (const [changes, field, message] of [
      [{ toDepartmentId: world.source.id }, "toDepartmentId", source],
      [{ toDepartmentId: testId("MISS") }, "toDepartmentId", missing],
      [
        { overrides: [{ ...override, toDepartmentId: world.source.id }] },
        "overrides",
        rows,
      ],
      [
        { overrides: [{ ...override, toDepartmentId: testId("MISS") }] },
        "overrides",
        missing,
      ],
      [{ overrides: [override, override] }, "overrides", rows],
      [
        { overrides: Array.from({ length: 101 }, () => override) },
        "overrides",
        invalid,
      ],
      [{ overrides: [{ ...override, kind: "other" }] }, "overrides", invalid],
      [{ targetToken: "bad" }, "targetToken", invalid],
    ] as const) {
      const response = await apiRequest("POST", `${world.base}/reassign`, {
        token: world.token,
        body: { ...body, ...changes },
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        message,
        fields: expect.arrayContaining([field]),
      });
    }
    const unknownField = await apiRequest("POST", `${world.base}/reassign`, {
      token: world.token,
      body: { ...body, extra: true },
    });
    expect(unknownField.status).toBe(422);
  });

  it("新しいオーナーが申請を承認でき、前のオーナーからは申請が見えない", async () => {
    const id = await addRequest([world.source.id]);
    const body = await input(0, 1);
    const saved = await apiRequest("POST", `${world.base}/reassign`, {
      token: world.token,
      body,
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      departmentId: world.source.id,
      version: 4,
      requestCount: 1,
      notifiedRequestCount: 1,
    });
    const review = await apiRequest("GET", "/api/case-requests", {
      token: world.newOwner.token,
    });
    expect(review.status).toBe(200);
    expect(await review.json()).toMatchObject({
      items: [expect.objectContaining({ id })],
    });
    const url = `/api/case-requests/${id}/approve`;
    const approve = { additionalCandidateIds: [] };
    expect(
      (
        await apiRequest("POST", url, {
          token: await sessionFor(world.oldOwner.userId),
          body: approve,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await apiRequest("POST", url, {
          token: await sessionFor(world.newOwner.userId),
          body: approve,
        })
      ).status,
    ).toBe(200);
    expect(await requestDepartments(id)).toEqual([world.destination.id]);
  });

  it.each([
    ["版が古い", "他の人が先に更新しました。読み込み直してください"],
    ["元の部署が無効", "無効な部署は変更できません"],
    [
      "付け替え先が無効",
      "付け替え先の部署が無効になりました。選び直してください",
    ],
    [
      "個別の付け替え先が無効",
      "付け替え先の部署が無効になりました。選び直してください",
    ],
    [
      "案件の件数が違う",
      "付け替えの対象が変わりました。一覧を読み込み直してください",
    ],
    [
      "申請の件数が違う",
      "付け替えの対象が変わりました。一覧を読み込み直してください",
    ],
    [
      "確認した後に同じ件数で対象が入れ替わった",
      "付け替えの対象が変わりました。一覧を読み込み直してください",
    ],
    [
      "対象にない個別指定",
      "付け替えの対象が変わりました。一覧を読み込み直してください",
    ],
    ["対象がない", "付け替える案件・申請はありません"],
  ] as const)(
    "%sなら409で理由を返し、何も変えない",
    async (change, message) => {
      const { source, destination } = world;
      const none = change === "対象がない";
      const kept = none ? undefined : await addCase(1, [source.id]);
      const other = await addCase(2, [destination.id]);
      if (!none) await addRequest([source.id]);
      const body: Record<string, unknown> = await input(
        none ? 0 : 1,
        none ? 0 : 1,
      );
      await applyChange(change, body, kept?.id, other.id);
      const before = await assignments();
      const response = await reassign(body);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "CONFLICT",
        message,
      });
      expect(await assignments()).toEqual(before);
    },
  );

  it("案件と申請の個別指定を1件ずつ受け付ける", async () => {
    const { source, destination } = world;
    const alternate = await insertDepartmentWithChannels("個別の行き先154c");
    const target = await addCase(1, [source.id]);
    const request = await addRequest([source.id]);
    const response = await reassign({
      ...(await input(1, 1)),
      overrides: [
        { kind: "case", id: target.id, toDepartmentId: alternate.id },
        { kind: "case_request", id: request, toDepartmentId: alternate.id },
      ],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      caseCount: 1,
      requestCount: 1,
    });
    expect(await requestDepartments(request)).toEqual([alternate.id]);
    expect((await assignments()).cases).toEqual([
      { case_id: target.id, department_id: alternate.id },
    ]);
    expect(destination.id).not.toBe(alternate.id);
  });

  it("1件ずつ送っても、案件の次に申請が欠けも重なりもなく並ぶ", async () => {
    const { source } = world;
    const cases = [
      await addCase(1, [source.id]),
      await addCase(2, [source.id]),
    ].map((item) => item.id);
    const requests = [
      await addRequest([source.id]),
      await addRequest([source.id]),
      await addRequest([source.id]),
    ];
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string =
        cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const response = await targets(`?limit=1${query}`);
      expect(response.status).toBe(200);
      const page: { items: { id: string }[]; nextCursor: string | null } =
        await response.json();
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual([...cases.sort(), ...requests.sort()]);
  });

  it("対象の一覧にない種類のカーソルは422で示す", async () => {
    const cursor = encodeCursor({ v: "other", id: newUlid() });
    const response = await targets(`?cursor=${encodeURIComponent(cursor)}`);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "入力内容を確かめてください",
      fields: ["cursor"],
    });
  });
});

describe("#154 AC-1 版の不一致と付け替え先の不存在", () => {
  it.each([
    {
      name: "版だけが一致しない",
      stale: true,
      missing: false,
      status: 409,
      expected: {
        code: "CONFLICT",
        message: "他の人が先に更新しました。読み込み直してください",
      },
    },
    {
      name: "付け替え先の部署だけがない",
      stale: false,
      missing: true,
      status: 422,
      expected: {
        code: "VALIDATION_ERROR",
        message: "付け替え先の部署が見つかりません",
        fields: ["toDepartmentId"],
      },
    },
    {
      name: "版が一致せず、付け替え先の部署もない",
      stale: true,
      missing: true,
      status: 409,
      expected: {
        code: "CONFLICT",
        message: "他の人が先に更新しました。読み込み直してください",
      },
    },
  ])(
    "$nameときは$statusを返し、何も変えない",
    async ({ stale, missing, status, expected }) => {
      await addRequest([world.source.id]);
      const body: Record<string, unknown> = await input(0, 1);
      if (stale) body.version = 2;
      if (missing) body.toDepartmentId = testId("MISS");
      const before = await assignments();
      const response = await reassign(body);
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject(expected);
      expect(await assignments()).toEqual(before);
    },
  );
});

describe("#151 B-11 W25 アーカイブ中の案件の担当部署の付け替え（D-9：書き込みの禁止の対象外）", () => {
  it("アーカイブ中の案件も、案件の件数に数えられ、付け替え先の部署に付け替わる", async () => {
    const target = await addCase(1, [world.source.id]);
    await archiveCaseRoom(target.roomId, world.admin.userId);
    const body = await input(1, 0);
    const response = await reassign(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ caseCount: 1 });
    expect((await assignments()).cases).toEqual([
      { case_id: target.id, department_id: world.destination.id },
    ]);
  });
});
