// #501 PR-B1 AC-2・AC-4：書き込み中の報告（EP-2-47 PUT /api/channels/:channelId/composing）と人数（EP-2-48 GET /api/channels/:channelId/composers）を、
// 実際のアプリ入口（index.ts の app）から一時 D1 に対して確かめる（計画 第2版 第3.3節 B1-R1〜R6、統括の判断の訂正 B1-R4・B1-R5）。
// 30秒の境界と人数の真偽は DB の試験（channel-composer.db.test.ts）に置き、ここでは入力・主体ごとの応答・副作用・時計の結線だけを見る。
// 期待値の根拠：
//   本人の決定（操作者には人数だけを見せる。操作者本人は数えない）・Issue #501 AC-4（誰が・何をは見せない）
//   計画 第2.2節の主体ごとの応答の表（報告は資格がなければ1種類の { tracked: false }。人数は 404・403・409）
//   統括の訂正 B1-R4（非公開の 404 は未参加の場合。参加済みで管理の権限がない人は 403）
//   統括の訂正 B1-R5（取得の前後で、件数だけでなく対象の行の内容を比べる）
//   既存の管理の規則（会社直属は全体管理者だけ。管理の条件は部署の有効性を見ない D-3）
//   Skill「backend-hono」「security」（validate() の 422 と fields、送信元の確認、GET で状態を変えない、X-Expected-User-Id の 409）
// 実装が前提とする約束（実装前。報告に一覧を書いた）：
//   ルート routes/channel-composers.ts の channelComposerRoutes() を index.ts の /api/channels に組み込む（channelRoutes() の後）
//   報告の本文は .strict()：tabId（UUID）・seq（整数 1〜Number.MAX_SAFE_INTEGER）・state（composing | ended）。成功は 200 { tracked: boolean }
//   人数の成功は 200 { count: number }。エラーの形は既存の validate() と AppError のまま
// データは架空（testuser_501rt_、[UNIT_TEST]、@example.com）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  auditTotal,
  cleanupComposerRows,
  composerRowsOf,
  composerTotal,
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
  insertMember,
  makeGlobalAdmin,
  makeOwner,
  type SeededDepartment,
} from "../../test/department-fixtures";
import { insertDm } from "../../test/dm-fixtures";
import {
  deactivateDepartment,
  insertModifyUser,
  type ModifyUser,
} from "../../test/message-modify-fixtures";
import { testId } from "../../test/role-fixtures";

const HEADER = "X-Expected-User-Id";
const BAD_ORIGIN = "https://origin.invalid";
const TAB = "3f2a9c4e-8b71-4d0a-9e6f-1c2b3a4d5e6f";

let deptA: SeededDepartment;
let deptB: SeededDepartment;
let ownerA: ModifyUser;
let ownerB: ModifyUser;
let admin: ModifyUser;
let member: ModifyUser;
let member2: ModifyUser;
let outsider: ModifyUser;
/** 部署 A の公開の通常のチャンネル（参加：ownerA・member・member2） */
let room: string;
const purgeRooms = new Set<string>();

const composingPath = (channelId: string) =>
  `/api/channels/${channelId}/composing`;
const composersPath = (channelId: string) =>
  `/api/channels/${channelId}/composers`;

function put(
  channelId: string,
  user: ModifyUser | null,
  body: unknown,
  options: { origin?: string; headers?: Record<string, string> } = {},
) {
  return apiRequest("PUT", composingPath(channelId), {
    token: user?.token ?? null,
    body,
    ...options,
  });
}

function get(
  channelId: string,
  user: ModifyUser | null,
  options: { headers?: Record<string, string> } = {},
) {
  return apiRequest("GET", composersPath(channelId), {
    token: user?.token ?? null,
    ...options,
  });
}

const composing = (seq: number, tabId = TAB) => ({
  tabId,
  seq,
  state: "composing",
});

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

beforeEach(async () => {
  deptA = await insertDepartmentWithChannels("501書き込みRT_A");
  deptB = await insertDepartmentWithChannels("501書き込みRT_B");
  ownerA = await insertModifyUser("testuser_501rt_ownera", deptA.id);
  ownerB = await insertModifyUser("testuser_501rt_ownerb", deptB.id);
  admin = await insertModifyUser("testuser_501rt_admin", deptA.id);
  member = await insertModifyUser("testuser_501rt_member", deptA.id);
  member2 = await insertModifyUser("testuser_501rt_member2", deptA.id);
  outsider = await insertModifyUser("testuser_501rt_outsider", deptB.id);
  await makeOwner(ownerA.userId, deptA.id);
  await makeOwner(ownerB.userId, deptB.id);
  await makeGlobalAdmin(admin.userId);
  room = await insertManagedChannel("501書き込みRT", {
    departmentId: deptA.id,
    members: [ownerA.userId, member.userId, member2.userId],
  });
});

afterEach(async () => {
  vi.useRealTimers();
  try {
    expect(await cleanupComposerRows()).toBe(0);
  } finally {
    await cleanupPurgeScenario(purgeRooms);
    purgeRooms.clear();
  }
});

describe("#501 AC-4 認証・入力（B1-R1）", () => {
  it("#501 AC-4（B1-R1）: 2本とも未ログインは 401", async () => {
    expect((await put(room, null, composing(1))).status).toBe(401);
    expect((await get(room, null)).status).toBe(401);
    expect(await composerTotal()).toBe(0);
  });

  it("#501 AC-4（B1-R1）: 2本とも、想定の利用者が Cookie の利用者と違えば 409 SESSION_USER_MISMATCH で、行を作らない", async () => {
    const headers = { [HEADER]: member2.userId };
    const reported = await put(room, member, composing(1), { headers });
    expect(reported.status).toBe(409);
    expect(await json(reported)).toMatchObject({
      code: "SESSION_USER_MISMATCH",
    });
    const counted = await get(room, ownerA, { headers });
    expect(counted.status).toBe(409);
    expect(await json(counted)).toMatchObject({
      code: "SESSION_USER_MISMATCH",
    });
    expect(await composerTotal()).toBe(0);
  });

  it.each([
    ["余分な項目", { ...composing(1), extra: 1 }, null],
    ["tabId の欠け", { seq: 1, state: "composing" }, "tabId"],
    ["seq の欠け", { tabId: TAB, state: "composing" }, "seq"],
    ["state の欠け", { tabId: TAB, seq: 1 }, "state"],
    [
      "tabId が UUID でない",
      { ...composing(1), tabId: "not-a-uuid-501" },
      "tabId",
    ],
    ["seq が 0", composing(0), "seq"],
    ["seq が負", composing(-1), "seq"],
    ["seq が小数", composing(1.5), "seq"],
    ["seq が上限超え", composing(Number.MAX_SAFE_INTEGER + 1), "seq"],
    ["seq が文字列", { ...composing(1), seq: "1" }, "seq"],
    ["state が他の値", { ...composing(1), state: "typing" }, "state"],
  ] as const)(
    "#501 AC-4（B1-R1）: 報告の入力が %s なら 422 VALIDATION_ERROR と fields。行を作らない",
    async (_label, body, field) => {
      const response = await put(room, member, body);
      expect(response.status).toBe(422);
      const error = await json(response);
      expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(Array.isArray(error.fields)).toBe(true);
      expect((error.fields as unknown[]).length).toBeGreaterThan(0);
      if (field !== null) expect(error.fields).toContain(field);
      expect(await composerTotal()).toBe(0);
    },
  );

  it("#501 AC-4（B1-R1）: channelId が ULID でなければ、報告も人数も 422（fields に channelId）", async () => {
    const reported = await put("not-a-ulid", member, composing(1));
    expect(reported.status).toBe(422);
    expect((await json(reported)).fields).toContain("channelId");
    const counted = await get("not-a-ulid", ownerA);
    expect(counted.status).toBe(422);
    expect((await json(counted)).fields).toContain("channelId");
  });

  it("#501 AC-4（B1-R1 境界）: seq は 1 と Number.MAX_SAFE_INTEGER を受け付ける", async () => {
    const first = await put(room, member, composing(1));
    expect(first.status).toBe(200);
    const last = await put(
      room,
      member,
      composing(Number.MAX_SAFE_INTEGER, crypto.randomUUID()),
    );
    expect(last.status).toBe(200);
    expect(await json(last)).toEqual({ tracked: true });
  });
});

describe("#501 AC-4 報告の応答（B1-R2・R3）", () => {
  it("#501 AC-4（B1-R2）: 参加者の報告は 200 { tracked: true }（鍵は tracked だけ）で、行が1つできる", async () => {
    const response = await put(room, member, composing(1));
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ tracked: true });
    const rows = await composerRowsOf(room);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: member.userId,
      tab_id: TAB,
      seq: 1,
      state: "composing",
    });
  });

  it("#501 AC-4（B1-R2・存在を伝えない）: 存在しない・見えない非公開・DM・案件・お知らせ・アーカイブ済み・未参加の公開は、すべて同じ本文の 200 { tracked: false } で、行が増えない", async () => {
    const privateRoom = await insertManagedChannel("501RT非公開", {
      departmentId: deptA.id,
      visibility: "private",
      members: [member2.userId],
    });
    const caseRoom = await insertManagedChannel("501RT案件", {
      departmentId: deptA.id,
      purpose: "case",
      members: [member.userId],
    });
    await insertMember(deptA.announcementChannelId, member.userId);
    const archived = await insertManagedChannel("501RTアーカイブ", {
      departmentId: deptA.id,
      members: [member.userId],
    });
    await markArchived(archived, ownerA.userId);
    const dm = await insertDm(member.userId, member2.userId);
    const targets: [string, ModifyUser][] = [
      [testId("501RTNONE"), member],
      [privateRoom, member],
      [dm, member],
      [caseRoom, member],
      [deptA.announcementChannelId, member],
      [archived, member],
      [room, outsider],
    ];
    const bodies = new Set<string>();
    for (const [target, user] of targets) {
      const response = await put(target, user, composing(1));
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ tracked: false });
      bodies.add(text);
    }
    expect(bodies.size).toBe(1);
    expect(await composerTotal()).toBe(0);
  });

  it("#501 AC-4（B1-R3・T3）: 同じ番号・古い番号は 200 { tracked: true } で、行は変わらない", async () => {
    expect(await json(await put(room, member, composing(3)))).toEqual({
      tracked: true,
    });
    const before = await composerRowsOf(room);
    for (const seq of [3, 2]) {
      const response = await put(room, member, composing(seq));
      expect(response.status).toBe(200);
      expect(await json(response)).toEqual({ tracked: true });
    }
    const ended = await put(room, member, {
      tabId: TAB,
      seq: 1,
      state: "ended",
    });
    expect(await json(ended)).toEqual({ tracked: true });
    expect(await composerRowsOf(room)).toEqual(before);
  });

  // コードレビュー1回目の重大1・統括の判断：同じ UUID は英字の大小が違っても同じタブ（タブごとの番号の決定）。
  // 大文字も 200 で受け付け、ルートで小文字にそろえて保存する。別の人の別の UUID は対照（数え続けられる）
  const UPPER_TAB = TAB.toUpperCase();
  const OTHER_TAB = "9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f";
  const ended = (seq: number, tabId = TAB) => ({
    tabId,
    seq,
    state: "ended",
  });

  it.each([
    [
      "小文字の終了（番号2）→ 大文字の入力中（番号1）",
      [ended(2), composing(1, UPPER_TAB)],
    ],
    [
      "小文字の入力中（番号1）→ 大文字の終了（進んだ番号2）",
      [composing(1), ended(2, UPPER_TAB)],
    ],
  ] as const)(
    "#501 AC-1・AC-4（B1-R3・重大1）: %s は同じタブ。保存行は1件で終了・番号2、人数に入らない。別の UUID の入力中は残って数える",
    async (_label, bodies) => {
      expect(
        await json(await put(room, member2, composing(1, OTHER_TAB))),
      ).toEqual({ tracked: true });
      for (const body of bodies) {
        const response = await put(room, member, body);
        expect(response.status).toBe(200);
        expect(await json(response)).toEqual({ tracked: true });
      }
      const rows = await composerRowsOf(room);
      expect(rows.filter((r) => r.user_id === member.userId)).toEqual([
        expect.objectContaining({ tab_id: TAB, seq: 2, state: "ended" }),
      ]);
      expect(rows.filter((r) => r.user_id === member2.userId)).toEqual([
        expect.objectContaining({
          tab_id: OTHER_TAB,
          seq: 1,
          state: "composing",
        }),
      ]);
      expect(await json(await get(room, ownerA))).toEqual({ count: 1 });
      await put(room, member2, ended(2, OTHER_TAB));
      expect(await json(await get(room, ownerA))).toEqual({ count: 0 });
    },
  );
});

describe("#501 AC-2 人数の主体ごとの応答（B1-R4）", () => {
  let privateRoom: string;
  let companyPublic: string;
  let companyPrivate: string;
  let companyPrivateJoined: string;

  beforeEach(async () => {
    privateRoom = await insertManagedChannel("501RT人数非公開", {
      departmentId: deptA.id,
      visibility: "private",
      members: [member.userId],
    });
    companyPublic = await insertManagedChannel("501RT会社公開", {
      departmentId: null,
      members: [member.userId],
    });
    companyPrivate = await insertManagedChannel("501RT会社非公開", {
      departmentId: null,
      visibility: "private",
      members: [member.userId],
    });
    companyPrivateJoined = await insertManagedChannel("501RT会社非公開参加", {
      departmentId: null,
      visibility: "private",
      members: [member.userId, ownerA.userId],
    });
  });

  it("#501 AC-2・AC-4（B1-R4・決定2）: 部署のオーナーと全体管理者は 200 で鍵は count だけ。操作者本人の入力中は含まない。再認証なしで通る", async () => {
    expect((await put(room, member, composing(1))).status).toBe(200);
    expect(
      (await put(room, ownerA, composing(1, crypto.randomUUID()))).status,
    ).toBe(200);
    const byOwner = await get(room, ownerA);
    expect(byOwner.status).toBe(200);
    expect(await json(byOwner)).toEqual({ count: 1 });
    const byAdmin = await get(room, admin);
    expect(byAdmin.status).toBe(200);
    expect(await json(byAdmin)).toEqual({ count: 2 });
  });

  it("#501 AC-2（B1-R4）: 読めるが管理できない一般社員は 403（公開・参加済みの非公開）", async () => {
    for (const target of [room, privateRoom]) {
      const response = await get(target, member);
      expect(response.status).toBe(403);
      expect(await json(response)).toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("#501 AC-2（B1-R4）: 未参加の非公開でも、範囲内の管理者（部署のオーナー・全体管理者）は 200", async () => {
    for (const user of [ownerA, admin]) {
      const response = await get(privateRoom, user);
      expect(response.status).toBe(200);
      expect(await json(response)).toEqual({ count: 0 });
    }
  });

  it("#501 AC-2（B1-R4・訂正）: 範囲外で未参加の非公開は、存在しない ID と同じ 404", async () => {
    const missing = await get(testId("501RTNONE"), ownerB);
    expect(missing.status).toBe(404);
    const missingBody = await json(missing);
    for (const user of [ownerB, outsider]) {
      const response = await get(privateRoom, user);
      expect(response.status).toBe(404);
      expect(await json(response)).toEqual(missingBody);
    }
  });

  it("#501 AC-2（B1-R4・訂正）: 会社直属のチャンネルに対する部署のオーナーは、公開 403・未参加の非公開 404・参加済みの非公開 403。全体管理者は 200", async () => {
    const pub = await get(companyPublic, ownerA);
    expect(pub.status).toBe(403);
    expect(await json(pub)).toMatchObject({ code: "FORBIDDEN" });
    expect((await get(companyPrivate, ownerA)).status).toBe(404);
    const joined = await get(companyPrivateJoined, ownerA);
    expect(joined.status).toBe(403);
    expect(await json(joined)).toMatchObject({ code: "FORBIDDEN" });
    const byAdmin = await get(companyPublic, admin);
    expect(byAdmin.status).toBe(200);
    expect(await json(byAdmin)).toEqual({ count: 0 });
  });

  it("#501 AC-2・AC-4（B1-R4・D-3）: 部署が無効でもオーナーは 200 で、その部署の参加者の報告は数えない", async () => {
    expect((await put(room, member, composing(1))).status).toBe(200);
    await deactivateDepartment(deptA.id);
    const response = await get(room, ownerA);
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ count: 0 });
    const reported = await put(room, member, composing(2));
    expect(await json(reported)).toEqual({ tracked: false });
  });

  it("#501 AC-2（B1-R4）: アーカイブ済み・通常以外は 409、削除中は 409 reason: deleting", async () => {
    const archived = await insertManagedChannel("501RT人数アーカイブ", {
      departmentId: deptA.id,
      members: [member.userId],
    });
    await markArchived(archived, ownerA.userId);
    for (const target of [archived, deptA.dedicatedChannelId]) {
      const response = await get(target, ownerA);
      expect(response.status).toBe(409);
      const error = await json(response);
      expect(error).toMatchObject({ code: "CONFLICT" });
      expect(error.reason).toBeUndefined();
    }
    const deleting = await insertManagedChannel("501RT人数削除中", {
      departmentId: deptA.id,
      members: [member.userId],
    });
    purgeRooms.add(deleting);
    await markArchived(deleting, admin.userId);
    await markPurging(deleting, admin.userId);
    const response = await get(deleting, ownerA);
    expect(response.status).toBe(409);
    expect(await json(response)).toMatchObject({
      code: "CONFLICT",
      reason: "deleting",
    });
  });
});

describe("#501 AC-4 時計の結線と副作用（B1-R5・R6）", () => {
  it("#501 AC-4（B1-R5・GET は状態を変えない）: T に報告、T+20,000 の取得の前後で対象の行の内容と監査の件数が同じ、T+30,000 の人数は0（取得で期限が延びない）", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    expect(await json(await put(room, member, composing(1)))).toEqual({
      tracked: true,
    });
    vi.setSystemTime(start + 20_000);
    const rowsBefore = await composerRowsOf(room);
    const auditsBefore = await auditTotal();
    expect(rowsBefore).toHaveLength(1);
    const counted = await get(room, ownerA);
    expect(counted.status).toBe(200);
    expect(await json(counted)).toEqual({ count: 1 });
    expect(await composerRowsOf(room)).toEqual(rowsBefore);
    expect(await auditTotal()).toBe(auditsBefore);
    vi.setSystemTime(start + 30_000);
    const expired = await get(room, ownerA);
    expect(expired.status).toBe(200);
    expect(await json(expired)).toEqual({ count: 0 });
    expect(await composerRowsOf(room)).toEqual(rowsBefore);
  });

  it("#501 AC-4（B1-R6・security）: 報告の PUT は送信元が違えば 403 FORBIDDEN_ORIGIN で、行が変わらない", async () => {
    expect((await put(room, member, composing(1))).status).toBe(200);
    const before = await composerRowsOf(room);
    const response = await put(room, member, composing(2), {
      origin: BAD_ORIGIN,
    });
    expect(response.status).toBe(403);
    expect(await json(response)).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    expect(await composerRowsOf(room)).toEqual(before);
  });
});
