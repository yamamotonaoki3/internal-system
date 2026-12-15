// #151（151-b）B-11：アーカイブ中の案件への書き込み（W1〜W19・W25）は、だれにも 404 で、DB は 1 行も変わらない。
// 全体管理者・担当部署のオーナー・一般の参加者のどれでも同じ（存在を漏らさない）。
// 判定は 404 が先（本文の形の検査より前）なので、本文は最小でよい。最後の SQL の割り込みは DB の層（*.archive-race.db.test.ts）で確かめる。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  archiveCaseRoom,
  archiveSnapshot,
} from "../../test/case-archive-fixtures";
import { CASES_BASE, addCaseMember } from "../../test/case-fixtures";
import {
  cleanupCaseRoomWorld,
  seedRoomMessage,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { insertTodo, todoIdAt } from "../../test/case-todo-fixtures";

let cw: CaseRoomWorld;
let todoId: string;
let deletedTodoId: string;

type Writer = {
  label: string;
  method: string;
  path: () => string;
  body?: unknown;
};

const base = () => `${CASES_BASE}/${cw.open.id}`;

const writers = (): Writer[] => [
  { label: "W1 編集", method: "PATCH", path: base, body: {} },
  {
    label: "W2 期限",
    method: "PATCH",
    path: () => `${base()}/due-date`,
    body: {},
  },
  { label: "W3 終了", method: "POST", path: () => `${base()}/close` },
  {
    label: "W4 再開",
    method: "POST",
    path: () => `${base()}/reopen`,
    body: {},
  },
  {
    label: "W5 参加者の追加",
    method: "POST",
    path: () => `${base()}/participants`,
    body: {},
  },
  {
    label: "W6 参加者の除外",
    method: "DELETE",
    path: () => `${base()}/participants/${cw.w.memberD1.id}`,
  },
  {
    label: "W7 TODO の作成",
    method: "POST",
    path: () => `${base()}/todos`,
    body: {},
  },
  {
    label: "W8 TODO の編集",
    method: "PATCH",
    path: () => `${base()}/todos/${todoId}`,
    body: {},
  },
  {
    label: "W9 TODO の完了",
    method: "POST",
    path: () => `${base()}/todos/${todoId}/complete`,
    body: {},
  },
  {
    label: "W9 TODO の完了の取り消し",
    method: "POST",
    path: () => `${base()}/todos/${todoId}/uncomplete`,
    body: {},
  },
  {
    label: "W10 TODO の削除",
    method: "DELETE",
    path: () => `${base()}/todos/${todoId}`,
    body: {},
  },
  {
    label: "W11 TODO の復元",
    method: "POST",
    path: () => `${base()}/todos/${deletedTodoId}/restore`,
    body: {},
  },
  {
    label: "W12 メッセージの投稿",
    method: "POST",
    path: () => `/api/rooms/${cw.open.roomId}/messages`,
    body: { body: "[UNIT_TEST]151アーカイブ後の投稿" },
  },
];

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  cw = await setupCaseRoomWorld(1540);
  await addCaseMember(cw.open.roomId, cw.w.admin.id);
  await seedRoomMessage(cw.open.roomId, cw.w.memberD1.id, 1);
  todoId = await insertTodo({
    id: todoIdAt(1),
    caseId: cw.open.id,
    title: "[UNIT_TEST]151TODO",
    createdBy: cw.w.memberS1.id,
  });
  deletedTodoId = await insertTodo({
    id: todoIdAt(2),
    caseId: cw.open.id,
    title: "[UNIT_TEST]151削除済みTODO",
    createdBy: cw.w.memberS1.id,
    deletedBy: cw.w.memberS1.id,
  });
  await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupCaseRoomWorld();
});

describe("#151 AC-5 B-11 アーカイブ中の案件への書き込みは 404（DB は変わらない）", () => {
  it.each([
    ["一般の参加者", () => cw.w.memberS1.token],
    ["担当部署のオーナー", () => cw.w.ownerS.token],
    ["全体管理者（参加者でもある）", () => cw.w.admin.token],
  ])(
    "#151 AC-5 B-11: %s の書き込みは、すべて 404 で DB が変わらない",
    async (_n, token) => {
      const before = await archiveSnapshot();
      for (const w of writers()) {
        const res = await apiRequest(w.method, w.path(), {
          token: token(),
          body: w.body,
        });
        expect(res.status, w.label).toBe(404);
      }
      expect(await archiveSnapshot()).toEqual(before);
    },
  );
});
