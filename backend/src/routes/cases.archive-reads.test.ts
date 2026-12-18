// #151（151-b）5-1 AC-22・AC-5、C-245 D-2：アーカイブ中の案件の中身（概要・詳細・参加者・メッセージ・返信・指名の候補・TODO の一覧・履歴・削除済み・添付の一覧）は、
// 151-b の時点では、全体管理者・担当部署のオーナー・一般の参加者のだれにも 404 を返す（151-d で、許可のある全体管理者だけに開く）。
// 実際のアプリ入口（index.ts の app）と隔離 D1 で確かめる。進行中のときは参加者に 200 が返ることを先に確かめ、404 がアーカイブによるものだと示す。
// 最後の SQL の性質（事前の確認のあとに確定した割り込み）は DB の層（case*.repository.archive-race.db.test.ts）で確かめ、ここでは重ねない。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import { archiveCaseRoom } from "../../test/case-archive-fixtures";
import {
  caseAttachmentIdAt,
  seedCaseAttachment,
} from "../../test/case-attachment-fixtures";
import { CASES_BASE, addCaseMember, joinedAt } from "../../test/case-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import { ulidAtMs } from "../../test/thread-fixtures";
import {
  cleanupCaseRoomWorld,
  seedRoomMessage,
  seedRoomReply,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { insertTodo, todoIdAt } from "../../test/case-todo-fixtures";
import {
  buildSearchIndex,
  cleanupSearchIndex,
} from "../../test/search-fixtures";

let cw: CaseRoomWorld;
let parentId: string;
let todoId: string;

type Reader = { label: string; path: () => string };

const readers = (): Reader[] => [
  { label: "概要", path: () => `${CASES_BASE}/${cw.open.id}` },
  { label: "詳細", path: () => `${CASES_BASE}/${cw.open.id}/detail` },
  {
    label: "添付の一覧",
    path: () => `${CASES_BASE}/${cw.open.id}/attachments`,
  },
  { label: "TODO の一覧", path: () => `${CASES_BASE}/${cw.open.id}/todos` },
  {
    label: "TODO の履歴",
    path: () => `${CASES_BASE}/${cw.open.id}/todos/${todoId}/events`,
  },
  {
    label: "TODO の削除済み",
    path: () => `${CASES_BASE}/${cw.open.id}/deleted-todos`,
  },
  {
    label: "メッセージの一覧",
    path: () => `/api/rooms/${cw.open.roomId}/messages?limit=50`,
  },
  {
    label: "返信の一覧",
    path: () => `/api/messages/${parentId}/replies?limit=50`,
  },
  {
    label: "指名の候補",
    path: () => `/api/rooms/${cw.open.roomId}/mention-candidates?limit=20`,
  },
];

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  cw = await setupCaseRoomWorld(1530);
  // 全体管理者を、有効な参加者にもする（C-134。参加者でも 404 になることを確かめる）
  await addCaseMember(cw.open.roomId, cw.w.admin.id);
  parentId = await seedRoomMessage(cw.open.roomId, cw.w.memberD1.id, 1);
  await seedRoomReply(cw.open.roomId, parentId, cw.w.memberS1.id, 2);
  todoId = await insertTodo({
    id: todoIdAt(1),
    caseId: cw.open.id,
    title: "[UNIT_TEST]151TODO",
    createdBy: cw.w.memberS1.id,
  });
  await insertTodo({
    id: todoIdAt(2),
    caseId: cw.open.id,
    title: "[UNIT_TEST]151削除済みTODO",
    createdBy: cw.w.memberS1.id,
    deletedBy: cw.w.memberS1.id,
  });
  await seedCaseAttachment({
    n: 1,
    roomId: cw.open.roomId,
    uploaderId: cw.w.memberS1.id,
    messageId: parentId,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupCaseRoomWorld();
});

describe("#151 AC-5 B-4 アーカイブ中の案件の中身は、だれにも 404", () => {
  it("#151 AC-5 B-4（対照）: アーカイブ前は、参加者が中身を読める（200）。404 がアーカイブによるものだと示す", async () => {
    for (const reader of readers()) {
      const res = await apiRequest("GET", reader.path(), {
        token: cw.w.memberS1.token,
      });
      expect(res.status, reader.label).toBe(200);
    }
    expect(caseAttachmentIdAt(1)).toBeTruthy();
  });

  it.each([
    ["一般の参加者", () => cw.w.memberS1.token],
    ["担当部署のオーナー（非参加）", () => cw.w.ownerS.token],
    ["全体管理者（有効な参加者でもある）", () => cw.w.admin.token],
    ["参加していない一般の社員", () => cw.w.memberS2.token],
  ])(
    "#151 AC-5 B-4: %s には、概要・詳細・添付・TODO・メッセージ・返信・指名の候補がすべて 404 NOT_FOUND",
    async (_label, token) => {
      await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
      for (const reader of readers()) {
        const res = await apiRequest("GET", reader.path(), { token: token() });
        expect(res.status, reader.label).toBe(404);
        const body = (await res.json()) as { code: string };
        expect(["NOT_FOUND", "CHANNEL_DELETED"], reader.label).toContain(
          body.code,
        );
      }
    },
  );

  it("#151 AC-5 B-4: アーカイブした案件が、ほかの案件の読み取りを妨げない（対象でない案件は 200 のまま）", async () => {
    await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
    const res = await apiRequest("GET", `${CASES_BASE}/${cw.other.id}/detail`, {
      token: cw.w.memberS2.token,
    });
    expect(res.status).toBe(200);
  });
});

describe("#151 AC-5 B-3 アーカイブ中の案件は、未読数・未読の対応表・メッセージの検索にも出ない", () => {
  const WORD = "151アーカイブ検索語";
  let searchTargetId: string;

  type Unread = { roomId: string; count: number };
  const unreadRooms = async (token: string, path: string) => {
    const res = await apiRequest("GET", `${path}?limit=100`, { token });
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: Unread[] }).items.map(
      (i) => i.roomId,
    );
  };
  const searchIds = async (token: string) => {
    const res = await apiRequest(
      "GET",
      `/api/search/messages?${new URLSearchParams({ q: WORD }).toString()}`,
      { token },
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: { messageId: string }[] }).items.map(
      (i) => i.messageId,
    );
  };

  beforeEach(async () => {
    // 未読は、参加の時刻より後のメッセージだけを数える（未読の下限）。参加（joinedAt）より後の時刻で入れる
    searchTargetId = await insertMessage({
      roomId: cw.open.roomId,
      senderId: cw.w.memberD1.id,
      id: ulidAtMs(Date.parse(joinedAt(60))),
      body: `[UNIT_TEST]${WORD}`,
      createdAt: joinedAt(60),
    });
    await buildSearchIndex();
  });

  afterEach(async () => {
    await cleanupSearchIndex();
  });

  it("#151 AC-5 B-3（対照）: アーカイブ前は、未読数・未読の対応表・検索に案件の部屋が出る", async () => {
    const token = cw.w.memberS1.token;
    expect(await unreadRooms(token, "/api/me/unread")).toContain(
      cw.open.roomId,
    );
    expect(await unreadRooms(token, "/api/me/unread/rooms")).toContain(
      cw.open.roomId,
    );
    expect(await searchIds(token)).toContain(searchTargetId);
  });

  it.each([
    ["一般の参加者", () => cw.w.memberS1.token],
    ["全体管理者（有効な参加者でもある）", () => cw.w.admin.token],
  ])(
    "#151 AC-5 B-3: %s の未読数・未読の対応表・検索に、アーカイブした案件の部屋もメッセージも出ない",
    async (_label, token) => {
      await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
      expect(await unreadRooms(token(), "/api/me/unread")).not.toContain(
        cw.open.roomId,
      );
      expect(await unreadRooms(token(), "/api/me/unread/rooms")).not.toContain(
        cw.open.roomId,
      );
      expect(await searchIds(token())).not.toContain(searchTargetId);
    },
  );
});
