// #501 PR-B2 AC-3・AC-4：アーカイブ前の呼びかけ（EP-2-49 PUT /api/channels/:channelId/close-call）を、
// 実際のアプリ入口（index.ts の app）から一時 D1 に対して確かめる（計画 第4版 第4.3節 C-R1〜C-R4）。
// 30秒・10分の境界と印の真偽は DB の試験（channel-close-call.db.test.ts）に置き、ここでは入力・主体ごとの応答・副作用・UUID の大小・時計の結線だけを見る。
// 期待値の根拠：
//   計画 第4版 2.8 の表（本文 .strict() の { waitId（UUID。小文字にそろえる）, active（真偽）}、応答は { calling } だけ）と EP-2-49 のエラー
//   計画 6.1（開始 { calling: true }、停止と停止の後の延長 { calling: false }）・2回目の軽微4（主体ごとの成功の値）
//   既存の管理の規則と B1-R4 の主体の組（会社直属は全体管理者だけ。非公開の 404 は未参加のとき、参加済みで管理できない人は 403。部署の有効性は見ない D-3）
//   既存の文言（channel-manage.service.ts・channel-rules.ts・authorization.ts）を試験の側に文字列で持ち、完全な一致で比べる（B1 の重い検査）
//   B1 のレビューの重大1（UUID の大文字と小文字は入口でそろえる）
//   本人の決定1（呼びかけは「待つ」から確定かキャンセルまで。30秒）・GET は状態を変えない
//   Skill「backend-hono」「security」（validate() の 422 と fields、送信元の確認、X-Expected-User-Id の 409）
// 実装が前提とする約束（実装前）：ルート routes/channel-composers.ts の channelComposerRoutes() に PUT /:channelId/close-call を足す（index.ts は変えない）。
//   一覧（EP-1-01 GET /api/rooms/:roomId/messages）の成功の応答に、条件を満たすときだけ closeCall: true（ないときは項目がない）
// データは架空（testuser_501ccr_、[UNIT_TEST]、@example.com）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  auditTotal,
  cleanupCloseCallRows,
  closeCallAudits,
  closeCallRowsOf,
  closeCallTotal,
} from "../../test/channel-composer-fixtures";
import {
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
} from "../../test/channel-purge-fixtures";
import {
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
  type SeededDepartment,
} from "../../test/department-fixtures";
import {
  deactivateDepartment,
  insertModifyUser,
  type ModifyUser,
} from "../../test/message-modify-fixtures";
import { testId } from "../../test/role-fixtures";

const HEADER = "X-Expected-User-Id";
const BAD_ORIGIN = "https://origin.invalid";
const WAIT = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";

/** 文言（計画 2.8 と既存の文言。本番の定数から作らない） */
const MESSAGES = {
  notFound: "チャンネルが見つかりません",
  forbidden: "この操作を行う権限がありません",
  alreadyProcessed: "この項目はすでに処理されています",
  archiveNotAllowed: "このチャンネルはアーカイブできません",
  deleting: "削除中です",
} as const;

let deptA: SeededDepartment;
let deptB: SeededDepartment;
let ownerA: ModifyUser;
let ownerB: ModifyUser;
let admin: ModifyUser;
let member: ModifyUser;
let member2: ModifyUser;
let outsider: ModifyUser;
/** 部署 A の公開の通常のチャンネル（参加：ownerA・admin・member・member2） */
let room: string;
const purgeRooms = new Set<string>();

const closeCallPath = (channelId: string) =>
  `/api/channels/${channelId}/close-call`;
const messagesPath = (roomId: string) => `/api/rooms/${roomId}/messages`;

function put(
  channelId: string,
  user: ModifyUser | null,
  body: unknown,
  options: { origin?: string; headers?: Record<string, string> } = {},
) {
  return apiRequest("PUT", closeCallPath(channelId), {
    token: user?.token ?? null,
    body,
    ...options,
  });
}

const call = (active: boolean, waitId = WAIT) => ({ waitId, active });

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

beforeEach(async () => {
  deptA = await insertDepartmentWithChannels("501呼びかけRT_A");
  deptB = await insertDepartmentWithChannels("501呼びかけRT_B");
  ownerA = await insertModifyUser("testuser_501ccr_ownera", deptA.id);
  ownerB = await insertModifyUser("testuser_501ccr_ownerb", deptB.id);
  admin = await insertModifyUser("testuser_501ccr_admin", deptA.id);
  member = await insertModifyUser("testuser_501ccr_member", deptA.id);
  member2 = await insertModifyUser("testuser_501ccr_member2", deptA.id);
  outsider = await insertModifyUser("testuser_501ccr_outsider", deptB.id);
  await makeOwner(ownerA.userId, deptA.id);
  await makeOwner(ownerB.userId, deptB.id);
  await makeGlobalAdmin(admin.userId);
  room = await insertManagedChannel("501呼びかけRT", {
    departmentId: deptA.id,
    members: [ownerA.userId, admin.userId, member.userId, member2.userId],
  });
});

afterEach(async () => {
  vi.useRealTimers();
  try {
    expect(await cleanupCloseCallRows()).toEqual({ rows: 0, audits: 0 });
  } finally {
    await cleanupPurgeScenario(purgeRooms);
    purgeRooms.clear();
  }
});

describe("#501 AC-4 認証・送信元・入力（C-R1）", () => {
  it("#501 AC-4（C-R1）: 未ログインは 401 で、行・監査を作らない", async () => {
    const audits = await auditTotal();
    expect((await put(room, null, call(true))).status).toBe(401);
    expect(await closeCallTotal()).toBe(0);
    expect(await auditTotal()).toBe(audits);
  });

  it("#501 AC-4（C-R1）: 想定の利用者が Cookie の利用者と違えば 409 SESSION_USER_MISMATCH で、行・監査を作らない", async () => {
    const response = await put(room, ownerA, call(true), {
      headers: { [HEADER]: member.userId },
    });
    expect(response.status).toBe(409);
    expect(await json(response)).toMatchObject({
      code: "SESSION_USER_MISMATCH",
    });
    expect(await closeCallTotal()).toBe(0);
    expect(await closeCallAudits(room)).toEqual([]);
  });

  it("#501 AC-4（C-R1・security）: 送信元が違えば 403 FORBIDDEN_ORIGIN で、行の内容と監査が前後で変わらない", async () => {
    expect(await json(await put(room, ownerA, call(true)))).toEqual({
      calling: true,
    });
    const rows = await closeCallRowsOf(room);
    const audits = await closeCallAudits(room);
    for (const body of [call(false), call(true, crypto.randomUUID())]) {
      const response = await put(room, ownerA, body, { origin: BAD_ORIGIN });
      expect(response.status).toBe(403);
      expect(await json(response)).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    }
    expect(await closeCallRowsOf(room)).toEqual(rows);
    expect(await closeCallAudits(room)).toEqual(audits);
  });

  it.each([
    ["余分な項目", { ...call(true), extra: 1 }, null],
    ["waitId の欠け", { active: true }, "waitId"],
    ["active の欠け", { waitId: WAIT }, "active"],
    ["waitId が UUID でない", call(true, "not-a-uuid-501"), "waitId"],
    ["waitId が数", { waitId: 501, active: true }, "waitId"],
    ["active が文字列", { waitId: WAIT, active: "true" }, "active"],
    ["active が数", { waitId: WAIT, active: 1 }, "active"],
    ["active が null", { waitId: WAIT, active: null }, "active"],
  ] as const)(
    "#501 AC-4（C-R1）: 本文が %s なら 422 VALIDATION_ERROR と fields。行・監査を作らない",
    async (_label, body, field) => {
      const response = await put(room, ownerA, body);
      expect(response.status).toBe(422);
      const error = await json(response);
      expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(Array.isArray(error.fields)).toBe(true);
      expect((error.fields as unknown[]).length).toBeGreaterThan(0);
      if (field !== null) expect(error.fields).toContain(field);
      expect(await closeCallTotal()).toBe(0);
      expect(await closeCallAudits(room)).toEqual([]);
    },
  );

  it("#501 AC-4（C-R1）: channelId が ULID でなければ 422（fields に channelId）", async () => {
    const response = await put("not-a-ulid", ownerA, call(true));
    expect(response.status).toBe(422);
    const error = await json(response);
    expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(error.fields).toContain("channelId");
    expect(await closeCallTotal()).toBe(0);
  });
});

describe("#501 AC-3 主体ごとの応答（C-R2・2回目の軽微4）", () => {
  let privateRoom: string;
  let companyPublic: string;
  let companyPrivate: string;
  let companyPrivateJoined: string;

  beforeEach(async () => {
    privateRoom = await insertManagedChannel("501呼びかけRT非公開", {
      departmentId: deptA.id,
      visibility: "private",
      members: [member.userId],
    });
    companyPublic = await insertManagedChannel("501呼びかけRT会社公開", {
      departmentId: null,
      members: [member.userId],
    });
    companyPrivate = await insertManagedChannel("501呼びかけRT会社非公開", {
      departmentId: null,
      visibility: "private",
      members: [member.userId],
    });
    companyPrivateJoined = await insertManagedChannel(
      "501呼びかけRT会社非公開参加",
      {
        departmentId: null,
        visibility: "private",
        members: [member.userId, ownerA.userId],
      },
    );
  });

  async function expectCalling(
    target: string,
    user: ModifyUser,
    body: { waitId: string; active: boolean },
    calling: boolean,
  ) {
    const response = await put(target, user, body);
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ calling });
  }

  async function expectError(
    target: string,
    user: ModifyUser,
    status: number,
    expected: Record<string, unknown>,
  ) {
    const response = await put(target, user, call(true, crypto.randomUUID()));
    expect(response.status).toBe(status);
    expect(await json(response)).toEqual(expected);
  }

  it.each([
    ["部署のオーナー", () => ownerA],
    ["全体管理者", () => admin],
  ] as const)(
    "#501 AC-3（C-R2・6.1）: %s は、開始で 200 { calling: true }、停止で 200 { calling: false }、停止の後の同じ回の延長で 200 { calling: false }（鍵は calling だけ。再認証なし）",
    async (_label, user) => {
      const waitId = crypto.randomUUID();
      await expectCalling(room, user(), call(true, waitId), true);
      await expectCalling(room, user(), call(true, waitId), true);
      await expectCalling(room, user(), call(false, waitId), false);
      await expectCalling(room, user(), call(true, waitId), false);
      expect(await closeCallRowsOf(room)).toEqual([
        expect.objectContaining({
          called_by: user().userId,
          wait_id: waitId,
          stopped: 1,
        }),
      ]);
    },
  );

  it("#501 AC-3（C-R2）: 読めるが管理できない一般社員は 403 FORBIDDEN（公開・参加済みの非公開）で、行を作らない", async () => {
    for (const target of [room, privateRoom])
      await expectError(target, member, 403, {
        code: "FORBIDDEN",
        message: MESSAGES.forbidden,
      });
    expect(await closeCallTotal()).toBe(0);
  });

  it("#501 AC-3（C-R2）: 未参加の非公開でも、範囲内の管理者（部署のオーナー・全体管理者）は 200 { calling: true }", async () => {
    for (const user of [ownerA, admin])
      await expectCalling(
        privateRoom,
        user,
        call(true, crypto.randomUUID()),
        true,
      );
  });

  it("#501 AC-3（C-R2）: 範囲外で未参加の非公開は、存在しない ID と同じ本文の 404", async () => {
    const missing = await put(testId("501CCRNONE"), ownerB, call(true));
    expect(missing.status).toBe(404);
    const missingBody = await json(missing);
    expect(missingBody).toEqual({
      code: "NOT_FOUND",
      message: MESSAGES.notFound,
    });
    for (const user of [ownerB, outsider]) {
      const response = await put(privateRoom, user, call(true));
      expect(response.status).toBe(404);
      expect(await json(response)).toEqual(missingBody);
    }
    expect(await closeCallTotal()).toBe(0);
  });

  it("#501 AC-3（C-R2）: 会社直属のチャンネルに対する部署のオーナーは、公開 403・未参加の非公開 404・参加済みの非公開 403。全体管理者は 200", async () => {
    await expectError(companyPublic, ownerA, 403, {
      code: "FORBIDDEN",
      message: MESSAGES.forbidden,
    });
    await expectError(companyPrivate, ownerA, 404, {
      code: "NOT_FOUND",
      message: MESSAGES.notFound,
    });
    await expectError(companyPrivateJoined, ownerA, 403, {
      code: "FORBIDDEN",
      message: MESSAGES.forbidden,
    });
    await expectCalling(
      companyPublic,
      admin,
      call(true, crypto.randomUUID()),
      true,
    );
  });

  it("#501 AC-3（C-R2・D-3）: 部署が無効でもオーナーは 200 { calling: true }", async () => {
    await deactivateDepartment(deptA.id);
    await expectCalling(room, ownerA, call(true), true);
  });

  it("#501 AC-3（C-R2）: アーカイブ済み・通常以外は 409 CONFLICT（本文に reason なし）、削除中は 409 reason: deleting（文言の完全な一致）", async () => {
    const archived = await insertManagedChannel("501呼びかけRTアーカイブ", {
      departmentId: deptA.id,
      members: [member.userId],
    });
    await markArchived(archived, ownerA.userId);
    await expectError(archived, ownerA, 409, {
      code: "CONFLICT",
      message: MESSAGES.alreadyProcessed,
    });
    await expectError(deptA.dedicatedChannelId, ownerA, 409, {
      code: "CONFLICT",
      message: MESSAGES.archiveNotAllowed,
    });
    const deleting = await insertManagedChannel("501呼びかけRT削除中", {
      departmentId: deptA.id,
      members: [member.userId],
    });
    purgeRooms.add(deleting);
    await markArchived(deleting, admin.userId);
    await markPurging(deleting, admin.userId);
    await expectError(deleting, ownerA, 409, {
      code: "CONFLICT",
      message: MESSAGES.deleting,
      reason: "deleting",
    });
    expect(await closeCallTotal()).toBe(0);
  });
});

describe("#501 AC-3 UUID の大文字と小文字（C-R3・B1 のレビューの重大1）", () => {
  it("#501 AC-3（C-R3）: 小文字で開始し、同じ UUID の大文字で停止 → 行は小文字の1件で停止、参加者の一覧に印がない", async () => {
    expect(await json(await put(room, ownerA, call(true)))).toEqual({
      calling: true,
    });
    expect(
      await json(await put(room, ownerA, call(false, WAIT.toUpperCase()))),
    ).toEqual({ calling: false });
    expect(await closeCallRowsOf(room)).toEqual([
      expect.objectContaining({
        called_by: ownerA.userId,
        wait_id: WAIT,
        stopped: 1,
      }),
    ]);
    const listed = await apiRequest("GET", messagesPath(room), {
      token: member.token,
    });
    expect(listed.status).toBe(200);
    expect(await json(listed)).not.toHaveProperty("closeCall");
  });

  it("#501 AC-3（C-R3）: 大文字で開始し、小文字で延長 → 行は小文字の1件で、期限が延びる（開始の監査は1件）", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    expect(
      await json(await put(room, ownerA, call(true, WAIT.toUpperCase()))),
    ).toEqual({ calling: true });
    vi.setSystemTime(start + 20_000);
    expect(await json(await put(room, ownerA, call(true)))).toEqual({
      calling: true,
    });
    expect(await closeCallRowsOf(room)).toEqual([
      {
        channel_id: room,
        called_by: ownerA.userId,
        wait_id: WAIT,
        expires_at_ms: start + 50_000,
        stopped: 0,
      },
    ]);
    expect(await closeCallAudits(room)).toHaveLength(1);
  });
});

describe("#501 AC-3 時計の結線と GET の副作用（C-R4）", () => {
  it("#501 AC-3（C-R4・決定1）: T に開始、T+20,000 の一覧（EP-1-01）で参加者に closeCall: true、T+30,000 で項目なし。一覧の取得の前後で待機の行の内容と監査の件数が同じ", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    expect(await json(await put(room, ownerA, call(true)))).toEqual({
      calling: true,
    });
    vi.setSystemTime(start + 20_000);
    const rowsBefore = await closeCallRowsOf(room);
    const auditsBefore = await auditTotal();
    const during = await apiRequest("GET", messagesPath(room), {
      token: member.token,
    });
    expect(during.status).toBe(200);
    expect(await json(during)).toMatchObject({ closeCall: true });
    expect(await closeCallRowsOf(room)).toEqual(rowsBefore);
    expect(await auditTotal()).toBe(auditsBefore);
    vi.setSystemTime(start + 30_000);
    const after = await apiRequest("GET", messagesPath(room), {
      token: member.token,
    });
    expect(after.status).toBe(200);
    expect(await json(after)).not.toHaveProperty("closeCall");
    expect(await closeCallRowsOf(room)).toEqual(rowsBefore);
    expect(await auditTotal()).toBe(auditsBefore);
  });
});
