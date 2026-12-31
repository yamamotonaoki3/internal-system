// S-05 メンバー一覧（listChannelMembers。決定記録 C-252）：チャンネルのメンバーを20人ずつ状態つきで返す API
// （GET /api/channels/:channelId/members?cursor=）を、実際のアプリ入口（index.ts の app）と隔離 D1 で確かめる。期待値は
// 設計書 docs/design/channels.md の節「S-05 メンバー一覧（listChannelMembers）」（応答の形・20人ずつ・利用者ID順・一言を返さない・扱いの表）から書き、実装から写さない。
//   応答 200 { memberCount, items: [{ id, displayName, status: { kind, returnAt } }], nextCursor }
//   未参加の公開・非公開の未参加・案件専用チャンネル・存在しない は 404 NOT_FOUND「チャンネルが見つかりません」（今の詳細と同じ文）
//   退職者（無効）は入れない。自分は入る。アーカイブしたチャンネルは今の読み取りの規則（参加者は読める）
// 別のチャンネルで受け取った cursor は、名簿を読める場合に限り 422（入力の誤り。fields に cursor）。読めない場合は 404 が先（実装で決めた細部）。
// データは架空のもの（testuser_285_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, insertReadyUser } from "../../test/api-request";
import { cleanupAuthTestData } from "../../test/auth-fixtures";
import {
  cleanupCaseRoomWorld,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import {
  cleanupChannelManageScenario,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  TEST_TAG,
  cleanupDepartmentTestData,
  insertChannel,
  insertMember,
} from "../../test/department-fixtures";
import { deactivateUser } from "../../test/dm-fixtures";
import { insertDepartment, insertUser } from "../../test/role-fixtures";
import { decodeCursor } from "../lib/cursor";

type User = { userId: string; token: string };
type MemberItem = {
  id: string;
  displayName: string;
  status: { kind: string; returnAt: string | null };
};
type MembersPage = {
  memberCount: number;
  items: MemberItem[];
  nextCursor: string | null;
};

const NOT_FOUND = { code: "NOT_FOUND", message: "チャンネルが見つかりません" };
const PAGE_SIZE = 20;
const PAST_RETURN_AT = "2026-01-05T09:00:00.000Z";
const STATUS_MESSAGE = `${TEST_TAG}285 一言は返さない`;

const membersPath = (roomId: string, cursor?: string) =>
  `/api/channels/${roomId}/members${
    cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`
  }`;

const getMembers = (roomId: string, token: string | null, cursor?: string) =>
  apiRequest("GET", membersPath(roomId, cursor), { token });

async function pageOf(
  roomId: string,
  user: User,
  cursor?: string,
): Promise<MembersPage> {
  const response = await getMembers(roomId, user.token, cursor);
  expect(response.status).toBe(200);
  return (await response.json()) as MembersPage;
}

async function setDisplayName(userId: string, name: string) {
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
    .bind(name, userId)
    .run();
}

async function setStatus(
  userId: string,
  status: { kind: string; returnAt: string | null; message: string | null },
) {
  await env.DB.prepare(
    `UPDATE users SET status_kind = ?, status_return_at = ?, status_message = ?,
       status_updated_at = ?, status_updated_by = ? WHERE id = ?`,
  )
    .bind(
      status.kind,
      status.returnAt,
      status.message,
      "2026-01-05T08:00:00.000Z",
      userId,
      userId,
    )
    .run();
}

describe("S-05 メンバー一覧（listChannelMembers。C-252）：表のチャンネルの行・ページ・状態", () => {
  let deptId: string;
  let viewer: User;
  let stranger: User;
  let channel: string;
  let otherIds: string[];
  let sequence = 0;

  /** 架空の社員を作る（表示名は見分けられるように付ける） */
  async function newMember(label: string): Promise<string> {
    sequence += 1;
    const id = await insertUser(
      `testuser_285_${label}_${String(sequence).padStart(3, "0")}`,
      deptId,
    );
    await setDisplayName(id, `テスト285${label}${sequence}`);
    return id;
  }

  /** viewer（withViewer が偽なら入れない）と others を参加させたチャンネルを作る。既定は部署の公開の通常チャンネル */
  async function channelWith(
    name: string,
    others: readonly string[],
    options: {
      visibility?: "public" | "private";
      purpose?: "normal" | "case";
      withViewer?: boolean;
    } = {},
  ) {
    const purpose = options.purpose ?? "normal";
    const roomId = await insertChannel({
      name: `${TEST_TAG}285 ${name}`,
      purpose,
      // 案件専用チャンネルは部署を持たない（承認の batch と同じ形）
      departmentId: purpose === "case" ? null : deptId,
      ...(options.visibility === undefined
        ? {}
        : { visibility: options.visibility }),
    });
    if (options.withViewer !== false) await insertMember(roomId, viewer.userId);
    for (const id of others) await insertMember(roomId, id);
    return roomId;
  }

  /** viewer が参加する、21人のチャンネルの1ページ目の nextCursor（形の正しい、別のチャンネルの cursor として使う） */
  async function validCursorOfAnotherChannel(): Promise<string> {
    const extra: string[] = [];
    for (let i = 0; i < 18; i += 1) extra.push(await newMember("C"));
    for (const id of extra) await insertMember(channel, id);
    const first = await pageOf(channel, viewer);
    expect(typeof first.nextCursor).toBe("string");
    return first.nextCursor ?? "";
  }

  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    sequence = 0;
    deptId = await insertDepartment("285 メンバーの一覧");
    viewer = await insertReadyUser("testuser_285_viewer", deptId);
    stranger = await insertReadyUser("testuser_285_stranger", deptId);
    await setDisplayName(viewer.userId, "テスト285閲覧者");
    await setDisplayName(stranger.userId, "テスト285未参加者");
    otherIds = [await newMember("A"), await newMember("B")];
    channel = await channelWith("公開", otherIds);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // アーカイブの記録はチャンネルと利用者を指すため、先に消す
    try {
      await cleanupChannelManageScenario();
    } finally {
      await cleanupAuthTestData();
      await cleanupDepartmentTestData();
    }
  });

  it("S-05 メンバー一覧: 参加者には 200 で、鍵は memberCount・items・nextCursor だけ。自分も一覧に入る", async () => {
    const page = await pageOf(channel, viewer);
    expect(Object.keys(page).sort()).toEqual(
      ["items", "memberCount", "nextCursor"].sort(),
    );
    expect(page.memberCount).toBe(3);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => item.id)).toContain(viewer.userId);
    expect(page.items.find((item) => item.id === viewer.userId)).toMatchObject({
      displayName: "テスト285閲覧者",
    });
  });

  it("S-05 メンバー一覧: ログインしていない時は 401（同じ URL を参加者が読むと 200）", async () => {
    const anonymous = await getMembers(channel, null);
    expect(anonymous.status).toBe(401);
    expect(JSON.stringify(await anonymous.json())).not.toContain(otherIds[0]);
    expect((await getMembers(channel, viewer.token)).status).toBe(200);
  });

  it("S-05 メンバー一覧 表「未参加の公開チャンネル」: 404 で、人数も名前も返さない", async () => {
    const response = await getMembers(channel, stranger.token);
    expect(response.status).toBe(404);
    const body: unknown = await response.json();
    expect(body).toEqual(NOT_FOUND);
    const text = JSON.stringify(body);
    for (const id of [viewer.userId, ...otherIds])
      expect(text).not.toContain(id);
    expect(text).not.toContain("テスト285");
    expect(text).not.toContain("memberCount");
  });

  it("S-05 メンバー一覧 表「非公開・未参加」: 404 で、存在しないチャンネルと同じ応答（存在を明かさない）", async () => {
    const privateRoom = await channelWith("非公開", otherIds, {
      visibility: "private",
    });
    const hidden = await getMembers(privateRoom, stranger.token);
    expect(hidden.status).toBe(404);
    expect(await hidden.json()).toEqual(NOT_FOUND);
    const missing = await getMembers(
      "01JNXNEXSTENT0000000000000",
      viewer.token,
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(NOT_FOUND);
    // 参加している非公開は読める（控え）
    expect((await pageOf(privateRoom, viewer)).memberCount).toBe(3);
  });

  it("S-05 メンバー一覧 表「退職者（無効）」: 一覧に入れず、人数にも数えない", async () => {
    const retired = otherIds[1] ?? "";
    await deactivateUser(retired);
    const page = await pageOf(channel, viewer);
    expect(page.memberCount).toBe(2);
    expect(page.items.map((item) => item.id)).not.toContain(retired);
    expect(page.items.map((item) => item.id).sort()).toEqual(
      [viewer.userId, otherIds[0] ?? ""].sort(),
    );
  });

  it("S-05 メンバー一覧 表「アーカイブしたチャンネル」: 今の読み取りの規則どおり、参加者は読め、未参加の公開は 404", async () => {
    await markArchived(channel, viewer.userId);
    const page = await pageOf(channel, viewer);
    expect(page.memberCount).toBe(3);
    expect(page.items).toHaveLength(3);
    const outsider = await getMembers(channel, stranger.token);
    expect(outsider.status).toBe(404);
    expect(await outsider.json()).toEqual(NOT_FOUND);
  });

  it("S-05 メンバー一覧: 21人目は次のページに出る。並びは利用者ID順で、重なりも抜けもなく、人数はどのページも21", async () => {
    const extra: string[] = [];
    for (let i = 0; i < 18; i += 1) extra.push(await newMember("P"));
    for (const id of extra) await insertMember(channel, id);
    const all = [viewer.userId, ...otherIds, ...extra].sort();
    expect(all).toHaveLength(21);

    const first = await pageOf(channel, viewer);
    expect(first.memberCount).toBe(21);
    expect(first.items).toHaveLength(PAGE_SIZE);
    expect(first.items.map((item) => item.id)).toEqual(all.slice(0, PAGE_SIZE));
    expect(typeof first.nextCursor).toBe("string");

    const second = await pageOf(channel, viewer, first.nextCursor ?? "");
    expect(second.memberCount).toBe(21);
    expect(second.items.map((item) => item.id)).toEqual(all.slice(PAGE_SIZE));
    expect(second.nextCursor).toBeNull();
  });

  it("S-05 メンバー一覧: ちょうど20人なら1ページで全員を返し、nextCursor は null", async () => {
    const extra: string[] = [];
    for (let i = 0; i < 17; i += 1) extra.push(await newMember("Q"));
    for (const id of extra) await insertMember(channel, id);
    const page = await pageOf(channel, viewer);
    expect(page.memberCount).toBe(PAGE_SIZE);
    expect(page.items).toHaveLength(PAGE_SIZE);
    expect(page.items.map((item) => item.id)).toEqual(
      [viewer.userId, ...otherIds, ...extra].sort(),
    );
    expect(page.nextCursor).toBeNull();
  });

  it.each(["not-a-cursor!!", "YWJj", "壊れた"])(
    "S-05 メンバー一覧: 壊れた cursor（%s）は 422 で、項目は cursor",
    async (cursor) => {
      const response = await getMembers(channel, viewer.token, cursor);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields: ["cursor"],
      });
    },
  );

  it("S-05 メンバー一覧: 別のチャンネルで受け取った cursor は 422（そのチャンネルの続きとして読まない）", async () => {
    const extra: string[] = [];
    for (let i = 0; i < 18; i += 1) extra.push(await newMember("R"));
    for (const id of extra) await insertMember(channel, id);
    const second = await channelWith("別のチャンネル", [...otherIds, ...extra]);
    const first = await pageOf(channel, viewer);
    expect(typeof first.nextCursor).toBe("string");
    const response = await getMembers(
      second,
      viewer.token,
      first.nextCursor ?? "",
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: ["cursor"],
    });
    // 元のチャンネルでは同じ cursor で続きが読める（控え）
    expect(
      (await pageOf(channel, viewer, first.nextCursor ?? "")).items,
    ).toHaveLength(1);
  });

  it("S-05 メンバー一覧: 状態の記録が無い人は、今の読み取りと同じく在席（available）・戻り予定 null", async () => {
    const page = await pageOf(channel, viewer);
    const item = page.items.find((entry) => entry.id === otherIds[0]);
    expect(item?.status).toEqual({ kind: "available", returnAt: null });
  });

  it("S-05 メンバー一覧: 戻り予定を過ぎた人は、記録した種類と戻り予定をそのまま返す（サーバーで変えない）。一言は返さない", async () => {
    const away = otherIds[1] ?? "";
    await setStatus(away, {
      kind: "away",
      returnAt: PAST_RETURN_AT,
      message: STATUS_MESSAGE,
    });
    const response = await getMembers(channel, viewer.token);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(STATUS_MESSAGE);
    const page = JSON.parse(text) as MembersPage;
    const item = page.items.find((entry) => entry.id === away);
    expect(item).toEqual({
      id: away,
      displayName: expect.stringContaining("テスト285B"),
      status: { kind: "away", returnAt: PAST_RETURN_AT },
    });
    for (const entry of page.items) {
      expect(Object.keys(entry).sort()).toEqual(
        ["displayName", "id", "status"].sort(),
      );
      expect(Object.keys(entry.status).sort()).toEqual(
        ["kind", "returnAt"].sort(),
      );
    }
  });

  it("S-05 メンバー一覧: 案件の行が無くても、用途が案件専用の部屋は参加者にも 404（人数も名前も返さない。詳細の判定は今のまま）", async () => {
    const caseRoom = await channelWith("案件の行が無い案件専用", otherIds, {
      visibility: "private",
      purpose: "case",
    });
    const response = await getMembers(caseRoom, viewer.token);
    expect(response.status).toBe(404);
    const body: unknown = await response.json();
    expect(body).toEqual(NOT_FOUND);
    const text = JSON.stringify(body);
    for (const id of otherIds) expect(text).not.toContain(id);
    expect(text).not.toContain("テスト285");
    // 詳細（EP-2-06）はこの Issue では変えない（今のまま参加者には 200）
    const detail = await apiRequest("GET", `/api/channels/${caseRoom}`, {
      token: viewer.token,
    });
    expect(detail.status).toBe(200);
  });

  it("S-05 メンバー一覧: 名簿を読めない部屋では、別のチャンネルの形の正しい cursor でも 422 より 404 が先。壊れた cursor はどの部屋でも 422", async () => {
    const cursor = await validCursorOfAnotherChannel();
    // cursor は channel のもの（v がチャンネルの ID）で、形は正しい
    expect(decodeCursor(cursor).v).toBe(channel);
    const unjoinedPublic = await channelWith("未参加の公開", otherIds, {
      withViewer: false,
    });
    const unjoinedPrivate = await channelWith("未参加の非公開", otherIds, {
      visibility: "private",
      withViewer: false,
    });
    const caseRoom = await channelWith("案件専用", otherIds, {
      visibility: "private",
      purpose: "case",
    });
    const unreadable = [
      unjoinedPublic,
      unjoinedPrivate,
      caseRoom,
      "01JNXNEXSTENT0000000000000",
    ];
    for (const roomId of unreadable) {
      const response = await getMembers(roomId, viewer.token, cursor);
      expect(response.status, roomId).toBe(404);
      expect(await response.json(), roomId).toEqual(NOT_FOUND);
    }
    for (const roomId of [...unreadable, channel]) {
      const response = await getMembers(roomId, viewer.token, "壊れた");
      expect(response.status, roomId).toBe(422);
      expect(await response.json(), roomId).toMatchObject({
        code: "VALIDATION_ERROR",
        fields: ["cursor"],
      });
    }
  });

  it("S-05 メンバー一覧: 件数（limit）は受け付けず 422（20人ずつに固定）", async () => {
    const response = await apiRequest(
      "GET",
      `/api/channels/${channel}/members?limit=5`,
      { token: viewer.token },
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("S-05 メンバー一覧 表「案件専用チャンネル」", () => {
  let cw: CaseRoomWorld;

  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    cw = await setupCaseRoomWorld(2850);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupCaseRoomWorld();
  });

  it("S-05 メンバー一覧 表「案件専用チャンネル」: 案件の参加者にも 404 で、人数も名前も返さない（詳細は今どおり 200）", async () => {
    const response = await getMembers(cw.open.roomId, cw.w.memberS1.token);
    expect(response.status).toBe(404);
    const body: unknown = await response.json();
    expect(body).toEqual(NOT_FOUND);
    expect(JSON.stringify(body)).not.toContain(cw.w.memberD1.id);
    const detail = await apiRequest("GET", `/api/channels/${cw.open.roomId}`, {
      token: cw.w.memberS1.token,
    });
    expect(detail.status).toBe(200);
  });

  it("S-05 メンバー一覧 表「案件専用チャンネル」: 部屋の用途が通常でも、案件の行がある部屋は参加者にも 404（案件の行による判定を単独で確かめる）", async () => {
    // この試験の中だけ、案件の部屋の用途を通常に変える（用途による判定に頼らず、案件の行の判定だけで拒否されるか）
    const setPurpose = (purpose: "normal" | "case") =>
      env.DB.prepare("UPDATE channels SET purpose = ? WHERE room_id = ?")
        .bind(purpose, cw.open.roomId)
        .run();
    await setPurpose("normal");
    try {
      const response = await getMembers(cw.open.roomId, cw.w.memberS1.token);
      expect(response.status).toBe(404);
      const body: unknown = await response.json();
      expect(body).toEqual(NOT_FOUND);
      expect(JSON.stringify(body)).not.toContain(cw.w.memberD1.id);
    } finally {
      await setPurpose("case");
    }
  });
});
