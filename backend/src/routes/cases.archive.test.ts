// #151（151-b）5-1 AC-21・AC-22、EP-5-21：案件のアーカイブ（POST /api/cases/:caseId/delete）を、実際のアプリ入口（index.ts の app）と隔離 D1 で確かめる。
// この層で確かめるもの（計画 B-1・B-3・B-18 の結合の行）：判定の順・応答の形・存在の非開示・再認証・本文の形・アーカイブの効果（一覧・概要・検索・未読から外れる）・通知の一覧の状態。
// 判定の順（C-245。変えない）：認証（401）・送信元（403 FORBIDDEN_ORIGIN）→ パスの形（422）→ 案件がない・見えない（404）
//   → 権限（担当部署のどれかのオーナー・全体管理者でなければ 403 FORBIDDEN）→ 再認証（403 REAUTH_REQUIRED）→ 本文の形（422 fields ["reason"]）
//   → すでにアーカイブ済み（409 reason "archived"）→ 200 { id, archivedAt }
// batch の前提・原子性は DB（db/case-archive.sql.db.test.ts）、読み取りの最後の SQL は DB・結合（cases.archive-reads.test.ts）で確かめ、ここでは重ねない。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import { insertAttachmentRow } from "../../test/attachment-fixtures";
import {
  archivePath,
  archiveEventsOf,
  archiveSnapshot,
  caseArchiveAudits,
  caseArchiveNotifications,
  channelState,
} from "../../test/case-archive-fixtures";
import { CASES_BASE, MISSING_CASE_ID } from "../../test/case-fixtures";
import {
  cleanupCaseRoomWorld,
  seedRoomMessage,
  seedRoomReply,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { insertTodo, todoIdAt } from "../../test/case-todo-fixtures";
import { app } from "../index";
import { BAD_ORIGIN, caseRequestIdAt } from "../../test/case-request-fixtures";
import { newSessionFor } from "../../test/message-modify-fixtures";

type ErrorBody = {
  code: string;
  message: string;
  fields?: string[];
  reason?: string;
};

let cw: CaseRoomWorld;
/** 再認証済み（1分前）のセッション */
let ownerS: string;
let ownerD: string;
let admin: string;
let memberS1: string;

const archive = (caseId: string, token: string | null, body?: unknown) =>
  apiRequest("POST", archivePath(caseId), { token, body: body ?? {} });

async function expectError(
  res: Response,
  status: number,
  expected: Partial<ErrorBody>,
) {
  expect(res.status).toBe(status);
  // 認証・送信元の確認はルートより前の層の応答なので、no-store を求めるのはルートの応答だけ
  if (status !== 401 && expected.code !== "FORBIDDEN_ORIGIN")
    expect(res.headers.get("Cache-Control") ?? "").toContain("no-store");
  expect(await res.json()).toMatchObject(expected);
}

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  cw = await setupCaseRoomWorld(1510);
  ownerS = await newSessionFor(cw.w.ownerS.id, 60_000);
  ownerD = await newSessionFor(cw.w.ownerD.id, 60_000);
  admin = await newSessionFor(cw.w.admin.id, 60_000);
  memberS1 = await newSessionFor(cw.w.memberS1.id, 60_000);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupCaseRoomWorld();
});

describe("#151 AC-2 B-1 アーカイブの認可と応答", () => {
  it("#151 AC-2 B-1: 担当部署のオーナー（参加していない）は 200 { id, archivedAt }。部屋もアーカイブされ、記録・監査・通知が1組できる", async () => {
    const res = await archive(cw.open.id, ownerS, {
      reason: "[UNIT_TEST]151理由",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control") ?? "").toContain("no-store");
    const body = (await res.json()) as { id: string; archivedAt: string };
    expect(Object.keys(body).sort()).toEqual(["archivedAt", "id"]);
    expect(body.id).toBe(cw.open.id);
    const state = await channelState(cw.open.roomId);
    expect(state.deleted_at).toBe(body.archivedAt);
    expect(state.deleted_by).toBe(cw.w.ownerS.id);
    const events = await archiveEventsOf(cw.open.roomId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      archived_by: cw.w.ownerS.id,
      archived_at: body.archivedAt,
      reason: "[UNIT_TEST]151理由",
      restored_at: null,
    });
    const audits = await caseArchiveAudits(cw.open.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_id: cw.w.ownerS.id,
      target_type: "case",
      result: "success",
    });
    // 理由の文は監査に入れない（有無だけ）
    expect(JSON.parse(audits[0]?.detail ?? "null")).toEqual({
      hasReason: true,
    });
    // 通知：操作した本人（参加者でない）を除く有効な参加者（memberS1・memberD1）。無効な参加者には届かない
    const notifications = await caseArchiveNotifications(cw.open.roomId);
    expect(notifications.map((n) => n.user_id).sort()).toEqual(
      [cw.w.memberS1.id, cw.w.memberD1.id].sort(),
    );
    for (const n of notifications) {
      expect(n).toMatchObject({
        kind: "case.archived",
        room_id: cw.open.roomId,
        message_id: null,
        target_id: events[0]?.id,
      });
    }
  });

  it("#151 AC-2 B-1: 全体管理者も 200（理由なし：省略・null どちらも可）。終了中の案件もアーカイブできる", async () => {
    const first = await archive(cw.open.id, admin);
    expect(first.status).toBe(200);
    expect((await archiveEventsOf(cw.open.roomId))[0]?.reason).toBeNull();
    expect((await caseArchiveAudits(cw.open.id))[0]?.detail).toBe(
      JSON.stringify({ hasReason: false }),
    );
    const second = await archive(cw.closed.id, admin, { reason: null });
    expect(second.status).toBe(200);
    expect((await channelState(cw.closed.roomId)).deleted_at).not.toBeNull();
  });

  it("#151 AC-2 B-1: 担当部署が複数でも、そのどれかのオーナーならアーカイブできる", async () => {
    await env.DB.prepare(
      "INSERT INTO case_departments (case_id, department_id) VALUES (?, ?)",
    )
      .bind(cw.open.id, cw.w.deptD.id)
      .run();
    expect((await archive(cw.open.id, ownerD)).status).toBe(200);
  });

  it("#151 AC-2・AC-14 B-1: 他部署のオーナー・参加していない一般のメンバーは 404（存在を明かさない）。何も変わらない", async () => {
    const before = await archiveSnapshot();
    const outsider = await newSessionFor(cw.w.memberS2.id, 60_000);
    await expectError(await archive(cw.open.id, ownerD), 404, {
      code: "NOT_FOUND",
    });
    await expectError(await archive(cw.open.id, outsider), 404, {
      code: "NOT_FOUND",
    });
    expect(await archiveSnapshot()).toEqual(before);
  });

  it("#151 AC-2・AC-14 B-1: 参加者であっても、担当部署のオーナーでも全体管理者でもなければ 403 FORBIDDEN（再認証より先）", async () => {
    const before = await archiveSnapshot();
    await expectError(await archive(cw.open.id, memberS1), 403, {
      code: "FORBIDDEN",
    });
    // 再認証なしの一般の参加者は、再認証ではなく権限の 403（権限のない人に再認証を求めない）
    const plain = await newSessionFor(cw.w.memberS1.id, null);
    await expectError(await archive(cw.open.id, plain), 403, {
      code: "FORBIDDEN",
    });
    expect(await archiveSnapshot()).toEqual(before);
  });

  it("#151 AC-2 B-1: 未認証は 401、許可していない送信元は 403 FORBIDDEN_ORIGIN、パスの形の誤りは 422、案件がなければ 404", async () => {
    await expectError(await archive(cw.open.id, null), 401, {
      code: "UNAUTHENTICATED",
    });
    const badOrigin = await apiRequest("POST", archivePath(cw.open.id), {
      token: ownerS,
      body: {},
      origin: BAD_ORIGIN,
    });
    await expectError(badOrigin, 403, { code: "FORBIDDEN_ORIGIN" });
    await expectError(
      await apiRequest("POST", `${CASES_BASE}/not-a-ulid/delete`, {
        token: ownerS,
        body: {},
      }),
      422,
      { code: "VALIDATION_ERROR" },
    );
    await expectError(await archive(MISSING_CASE_ID, ownerS), 404, {
      code: "NOT_FOUND",
    });
  });

  it("#151 AC-2 B-1: 再認証の期限が切れている（または再認証なしの）オーナーは 403 REAUTH_REQUIRED で、何も変わらない", async () => {
    const before = await archiveSnapshot();
    const expired = await newSessionFor(cw.w.ownerS.id, 6 * 60_000);
    const none = await newSessionFor(cw.w.ownerS.id, null);
    await expectError(await archive(cw.open.id, expired), 403, {
      code: "REAUTH_REQUIRED",
    });
    await expectError(await archive(cw.open.id, none), 403, {
      code: "REAUTH_REQUIRED",
    });
    expect(await archiveSnapshot()).toEqual(before);
  });

  it.each([
    ["空文字", ""],
    ["空白だけ", "   "],
    ["501 文字", "あ".repeat(501)],
    ["数値", 123],
    ["配列", ["理由"]],
  ])(
    "#151 AC-2 B-1: 理由が %s なら 422 VALIDATION_ERROR（fields reason）で、何も変わらない",
    async (_label, reason) => {
      const before = await archiveSnapshot();
      await expectError(await archive(cw.open.id, ownerS, { reason }), 422, {
        code: "VALIDATION_ERROR",
        fields: ["reason"],
      });
      expect(await archiveSnapshot()).toEqual(before);
    },
  );

  it("#151 AC-2 B-1: 理由は前後の空白を除き、500 文字ちょうどは通る", async () => {
    const res = await archive(cw.open.id, ownerS, {
      reason: `  ${"あ".repeat(500)}  `,
    });
    expect(res.status).toBe(200);
    expect((await archiveEventsOf(cw.open.roomId))[0]?.reason).toBe(
      "あ".repeat(500),
    );
  });

  it("#151 AC-2 B-1（W21）: 二重のアーカイブは、管理できる人に 409 reason archived、管理できない人に 404。記録は1件のまま", async () => {
    expect((await archive(cw.open.id, ownerS)).status).toBe(200);
    await expectError(await archive(cw.open.id, ownerS), 409, {
      code: "CONFLICT",
      reason: "archived",
    });
    await expectError(await archive(cw.open.id, admin), 409, {
      code: "CONFLICT",
      reason: "archived",
    });
    await expectError(await archive(cw.open.id, memberS1), 404, {
      code: "NOT_FOUND",
    });
    await expectError(await archive(cw.open.id, ownerD), 404, {
      code: "NOT_FOUND",
    });
    expect(await archiveEventsOf(cw.open.roomId)).toHaveLength(1);
    expect(await caseArchiveAudits(cw.open.id)).toHaveLength(1);
  });

  it("#151 AC-2 B-1: 別の案件のアーカイブは、対象の案件だけを変える", async () => {
    expect((await archive(cw.open.id, ownerS)).status).toBe(200);
    expect((await channelState(cw.other.roomId)).deleted_at).toBeNull();
    expect((await channelState(cw.closed.roomId)).deleted_at).toBeNull();
    expect(await archiveEventsOf(cw.other.roomId)).toEqual([]);
  });
});

describe("#151 AC-3 B-3 アーカイブした案件は、全体管理者を含む誰の一覧・概要・検索・未読にも出ない", () => {
  const list = (token: string, scope: "joined" | "all", status = "active") =>
    apiRequest(
      "GET",
      `${CASES_BASE}?scope=${scope}&status=${status}&limit=50`,
      {
        token,
      },
    );

  async function idsOf(res: Response): Promise<string[]> {
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: { id: string }[] }).items.map(
      (item) => item.id,
    );
  }

  it("#151 AC-3 B-3: アーカイブの後、一覧（scope・status のすべて）・概要が 404 になる。ほかの案件は残る", async () => {
    expect((await archive(cw.open.id, ownerS)).status).toBe(200);
    expect((await archive(cw.closed.id, ownerS)).status).toBe(200);
    for (const [token, scope] of [
      [cw.w.memberS1.token, "joined"],
      [cw.w.memberS1.token, "all"],
      [admin, "all"],
      [ownerS, "all"],
    ] as const) {
      for (const status of ["active", "closed"]) {
        const ids = await idsOf(await list(token, scope, status));
        expect(ids).not.toContain(cw.open.id);
        expect(ids).not.toContain(cw.closed.id);
      }
    }
    expect(await idsOf(await list(admin, "all"))).toContain(cw.other.id);
    for (const token of [cw.w.memberS1.token, admin, ownerS]) {
      await expectError(
        await apiRequest("GET", `${CASES_BASE}/${cw.open.id}`, { token }),
        404,
        { code: "NOT_FOUND" },
      );
    }
  });

  it("#151 AC-3 B-3: メッセージ・返信・TODO・添付・リアクション・既読・参加者・担当部署・案件の行は DB に残り、案件番号は再利用されない", async () => {
    const roomId = cw.open.roomId;
    const parent = await seedRoomMessage(roomId, cw.w.memberD1.id, 1);
    await seedRoomReply(roomId, parent, cw.w.memberS1.id, 2);
    await insertTodo({
      id: todoIdAt(1),
      caseId: cw.open.id,
      title: "[UNIT_TEST]151TODO",
      createdBy: cw.w.memberS1.id,
    });
    await insertAttachmentRow({
      roomId,
      uploaderId: cw.w.memberS1.id,
      messageId: parent,
    });
    const before = await archiveSnapshot();
    expect(before.messages).toHaveLength(2);
    expect(before.todos).toHaveLength(1);
    expect(before.attachments).toHaveLength(1);
    expect((await archive(cw.open.id, ownerS)).status).toBe(200);
    const after = await archiveSnapshot();
    // アーカイブが変えるのは、部屋の状態・記録・監査・通知だけ。中身の行は 1 行も消えず、変わらない
    expect({
      cases: after.cases,
      members: after.members,
      departments: after.departments,
      todos: after.todos,
      todoEvents: after.todoEvents,
      messages: after.messages,
      attachments: after.attachments,
      reactions: after.reactions,
      readPositions: after.readPositions,
      threadReadPositions: after.threadReadPositions,
    }).toEqual({
      cases: before.cases,
      members: before.members,
      departments: before.departments,
      todos: before.todos,
      todoEvents: before.todoEvents,
      messages: before.messages,
      attachments: before.attachments,
      reactions: before.reactions,
      readPositions: before.readPositions,
      threadReadPositions: before.threadReadPositions,
    });
    expect(
      after.audits.filter((a) => a.action === "case.archive"),
    ).toHaveLength(1);
  });
});

describe("#151 AC-8 B-18 通知（アーカイブ）", () => {
  const notificationsOf = async (token: string) => {
    const res = await apiRequest("GET", "/api/me/notifications?limit=50", {
      token,
    });
    expect(res.status).toBe(200);
    return (
      (await res.json()) as {
        items: {
          kind: string;
          roomId: string | null;
          targetId: string | null;
          reason?: string | null;
          roomArchived?: boolean;
        }[];
      }
    ).items;
  };

  it("#151 AC-8 B-18: 宛先は操作した本人を除く有効な参加者。理由は一覧の reason に出て、roomArchived は真", async () => {
    // 操作者が参加者でもある場合：本人には届かない。参加していない全体管理者にも届かない
    await env.DB.prepare(
      "INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES (?, ?, ?)",
    )
      .bind(cw.open.roomId, cw.w.ownerS.id, "2026-11-17T03:10:00.000Z")
      .run();
    expect(
      (
        await archive(cw.open.id, ownerS, {
          reason: "[UNIT_TEST]151一覧の理由",
        })
      ).status,
    ).toBe(200);
    const mine = await notificationsOf(cw.w.memberS1.token);
    const archived = mine.filter((n) => n.kind === "case.archived");
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({
      roomId: cw.open.roomId,
      reason: "[UNIT_TEST]151一覧の理由",
      roomArchived: true,
    });
    // 本人（ownerS）・非参加の全体管理者・無効な参加者には作られない
    const recipients = (await caseArchiveNotifications(cw.open.roomId)).map(
      (n) => n.user_id,
    );
    expect(recipients).not.toContain(cw.w.ownerS.id);
    expect(recipients).not.toContain(cw.w.admin.id);
    expect(recipients).not.toContain(cw.w.inactive.id);
  });

  it("#151 AC-8 B-18: 終了・再開の古い通知は、案件がアーカイブされたら roomArchived が真。ほかの案件の通知は偽のまま", async () => {
    // 終了の通知（target_id は案件 ID。room_id なし）を、案件ごとに1件ずつ入れる
    const seed = (id: string, caseId: string) =>
      env.DB.prepare(
        "INSERT INTO notifications (id, user_id, kind, room_id, message_id, target_id, created_at, read_at) VALUES (?, ?, 'case.closed', NULL, NULL, ?, '2026-11-17T03:20:00.000Z', NULL)",
      )
        .bind(id, cw.w.memberS1.id, caseId)
        .run();
    await seed(caseRequestIdAt(1_870_000_000_000), cw.open.id);
    await seed(caseRequestIdAt(1_870_000_001_000), cw.other.id);
    expect((await archive(cw.open.id, ownerS)).status).toBe(200);
    const items = await notificationsOf(cw.w.memberS1.token);
    const closedOpen = items.find((n) => n.targetId === cw.open.id);
    const closedOther = items.find(
      (n) => n.kind === "case.closed" && n.targetId === cw.other.id,
    );
    expect(closedOpen?.roomArchived).toBe(true);
    expect(closedOther?.roomArchived).toBe(false);
  });
});

describe("#151 AC-2 R6 本文の外形の検証は、資格と再認証の判定の後（EP-5-21 の表 A の順）", () => {
  // 本文の外形が不正（オブジェクトでない）。どの状態でも同じ本文を送り、状態ごとの拒否の順を確かめる
  const BAD_BODY: unknown[] = [[1], "text", 5];

  it.each(BAD_BODY)(
    "#151 AC-2 R6: 不正な本文（%j）：見えない人は 404、権限のない参加者は 403、再認証なしは 403 REAUTH_REQUIRED、認可済みは 422。どれも書き込まない",
    async (badBody) => {
      const before = await archiveSnapshot();
      const outsider = await newSessionFor(cw.w.memberS2.id, 60_000);
      const noReauth = await newSessionFor(cw.w.ownerS.id, null);
      await expectError(await archive(cw.open.id, outsider, badBody), 404, {
        code: "NOT_FOUND",
      });
      await expectError(await archive(cw.open.id, memberS1, badBody), 403, {
        code: "FORBIDDEN",
      });
      await expectError(await archive(cw.open.id, noReauth, badBody), 403, {
        code: "REAUTH_REQUIRED",
      });
      await expectError(await archive(cw.open.id, ownerS, badBody), 422, {
        code: "VALIDATION_ERROR",
        fields: ["reason"],
      });
      expect(await archiveSnapshot()).toEqual(before);
    },
  );

  it("#151 AC-2 N6: 構文の誤った JSON も、同じ順（見えない人は 404・権限のない参加者は 403・再認証なしは 403 REAUTH_REQUIRED・認可済みは 422）。書き込まない", async () => {
    const before = await archiveSnapshot();
    // 本文を JSON にせず、壊れた文字列のまま送る
    const broken = {
      request: (path: string, init: RequestInit, env: Env, ctx?: unknown) =>
        app.request(
          path,
          { ...init, body: "{ not json" },
          env,
          ctx as ExecutionContext,
        ),
    } as unknown as typeof app;
    const send = (token: string) =>
      apiRequest("POST", archivePath(cw.open.id), {
        token,
        body: {},
        application: broken,
      });
    const outsider = await newSessionFor(cw.w.memberS2.id, 60_000);
    const noReauth = await newSessionFor(cw.w.ownerS.id, null);
    await expectError(await send(outsider), 404, { code: "NOT_FOUND" });
    await expectError(await send(memberS1), 403, { code: "FORBIDDEN" });
    await expectError(await send(noReauth), 403, { code: "REAUTH_REQUIRED" });
    await expectError(await send(ownerS), 422, {
      code: "VALIDATION_ERROR",
      fields: ["reason"],
    });
    expect(await archiveSnapshot()).toEqual(before);
  });

  it("#151 AC-2 N6: 本文の読み取り自体の失敗は、本文の形の 422 にせず 500。書き込まない", async () => {
    const before = await archiveSnapshot();
    const failing = {
      request: (path: string, init: RequestInit, env: Env, ctx?: unknown) =>
        app.request(
          path,
          {
            ...init,
            body: new ReadableStream({
              start(controller) {
                controller.error(
                  new Error("[UNIT_TEST] 注入した読み取りの失敗"),
                );
              },
            }),
            duplex: "half",
          } as RequestInit,
          env,
          ctx as ExecutionContext,
        ),
    } as unknown as typeof app;
    const res = await apiRequest("POST", archivePath(cw.open.id), {
      token: ownerS,
      body: {},
      application: failing,
    });
    expect(res.status).toBe(500);
    expect(await archiveSnapshot()).toEqual(before);
  });
});
