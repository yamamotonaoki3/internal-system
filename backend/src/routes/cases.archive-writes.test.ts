// #151（151-b）B-11：アーカイブ中の案件への書き込み（W1〜W19）は、だれにも 404 で、DB は 1 行も変わらない。
// 表（Issue #151 のコメントの行 ID）と 1 対 1 に並べる。W25（部署の付け替え）は書き込みの禁止の対象外で、departments.reassign.test.ts で確かめる。
// 各行に対照を付ける：アーカイブの前は同じ呼び出しが 404 にならない（本文の形が足りず 422 でもよい。判定は 404 が先なので、404 でないことが「案件の部屋に届いた」証拠）。
// 全体管理者・担当部署のオーナー・一般の参加者のどれでも同じ（存在を漏らさない）。最後の SQL の割り込みは DB の層（*.archive-race.db.test.ts）で確かめる。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEXT_BYTES } from "../../test/attachment-files";
import {
  bucket,
  insertAttachmentRow,
  storedKeys,
  uploadFile,
} from "../../test/attachment-fixtures";
import { apiRequest } from "../../test/api-request";
import {
  archiveCaseRoom,
  archiveSnapshot,
} from "../../test/case-archive-fixtures";
import { CASES_BASE, addCaseMember } from "../../test/case-fixtures";
import {
  cleanupCaseRoomWorld,
  seedRoomMessage,
  seedRoomReply,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { insertTodo, todoIdAt } from "../../test/case-todo-fixtures";

let cw: CaseRoomWorld;
let todoId: string;
let deletedTodoId: string;
let messageId: string;
let replyId: string;
let attachmentId: string;
let keysAtStart: string[];

type Writer = {
  /** 表の行 ID と名前 */
  label: string;
  run: (token: string) => Response | Promise<Response>;
};

const base = () => `${CASES_BASE}/${cw.open.id}`;
const call = (
  method: string,
  path: () => string,
  body?: unknown,
): ((token: string) => Promise<Response>) => {
  return (token) => apiRequest(method, path(), { token, body });
};

const writers = (): Writer[] => [
  { label: "W1 再編集", run: call("PATCH", base, {}) },
  {
    label: "W2 納期",
    run: call("PATCH", () => `${base()}/due-date`, {}),
  },
  {
    label: "W3 参加者の追加",
    run: call("POST", () => `${base()}/participants`, {}),
  },
  {
    label: "W4 参加者の削除・退出",
    run: call("DELETE", () => `${base()}/participants/${cw.w.memberD1.id}`),
  },
  { label: "W5 終了", run: call("POST", () => `${base()}/close`) },
  {
    label: "W6 再開",
    run: call("POST", () => `${base()}/reopen`, {}),
  },
  {
    label: "W7 TODO の作成",
    run: call("POST", () => `${base()}/todos`, {}),
  },
  {
    label: "W8 TODO の変更",
    run: call("PATCH", () => `${base()}/todos/${todoId}`, {}),
  },
  {
    label: "W9 TODO の完了",
    run: call("POST", () => `${base()}/todos/${todoId}/complete`, {}),
  },
  {
    label: "W9 TODO の未完了",
    run: call("POST", () => `${base()}/todos/${todoId}/uncomplete`, {}),
  },
  {
    label: "W10 TODO の削除",
    run: call("DELETE", () => `${base()}/todos/${todoId}`, {}),
  },
  {
    label: "W11 TODO の復元",
    run: call("POST", () => `${base()}/todos/${deletedTodoId}/restore`, {}),
  },
  {
    label: "W12 添付の公開範囲の変更",
    run: call("PATCH", () => `/api/attachments/${attachmentId}`, {
      publicationVisibility: "public_archive",
    }),
  },
  {
    label: "W13 部屋：投稿",
    run: call("POST", () => `/api/rooms/${cw.open.roomId}/messages`, {
      body: "[UNIT_TEST]151アーカイブ後の投稿",
    }),
  },
  {
    label: "W14 部屋：返信",
    run: call("POST", () => `/api/messages/${messageId}/replies`, {
      body: "[UNIT_TEST]151アーカイブ後の返信",
    }),
  },
  {
    label: "W15 部屋：編集",
    run: call("PATCH", () => `/api/messages/${replyId}`, {
      body: "[UNIT_TEST]151アーカイブ後の編集",
    }),
  },
  {
    label: "W16 部屋：削除",
    run: call("DELETE", () => `/api/messages/${replyId}`),
  },
  {
    label: "W17 部屋：リアクション",
    run: call("POST", () => `/api/messages/${messageId}/reactions`, {
      kind: "stamp",
      value: "like",
    }),
  },
  {
    label: "W18 部屋：添付のアップロード",
    run: (token) =>
      uploadFile(
        { kind: "room", roomId: cw.open.roomId },
        "[UNIT_TEST]151アップロード.txt",
        TEXT_BYTES,
        token,
      ),
  },
  {
    label: "W18 部屋：添付の削除",
    run: call("DELETE", () => `/api/attachments/${attachmentId}`),
  },
  {
    label: "W19 既読の位置（部屋）",
    run: call("PUT", () => `/api/rooms/${cw.open.roomId}/read-position`, {
      lastReadMessageId: messageId,
    }),
  },
  {
    label: "W19 既読の位置（スレッド）",
    run: call("PUT", () => `/api/messages/${messageId}/thread-read-position`, {
      lastReadMessageId: replyId,
    }),
  },
];

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  keysAtStart = await storedKeys();
  cw = await setupCaseRoomWorld(1540);
  await addCaseMember(cw.open.roomId, cw.w.admin.id);
  messageId = await seedRoomMessage(cw.open.roomId, cw.w.memberD1.id, 1);
  replyId = await seedRoomReply(cw.open.roomId, messageId, cw.w.memberS1.id, 2);
  attachmentId = await insertAttachmentRow({
    roomId: cw.open.roomId,
    uploaderId: cw.w.memberS1.id,
    messageId,
    sizeBytes: TEXT_BYTES.length,
  });
  await bucket().put(`attachments/${attachmentId}`, TEXT_BYTES);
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
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const key of await storedKeys())
    if (!keysAtStart.includes(key)) await bucket().delete(key);
  await cleanupCaseRoomWorld();
});

describe("#151 AC-5 B-11 対照：アーカイブの前は、書き込みが案件の部屋に届く（404 にならない）", () => {
  it.each(writers().map((w) => w.label))(
    "#151 AC-5 B-11 対照: %s は、アーカイブの前は全体管理者に 404 を返さない",
    async (label) => {
      const writer = writers().find((w) => w.label === label);
      if (writer === undefined) throw new Error(label);
      const res = await writer.run(cw.w.admin.token);
      expect(res.status, label).not.toBe(404);
      expect(res.status, label).toBeLessThan(500);
    },
  );
});

describe("#151 AC-5 B-11 アーカイブ中の案件への書き込みは 404（DB は変わらない）", () => {
  it.each([
    ["一般の参加者", () => cw.w.memberS1.token],
    ["担当部署のオーナー", () => cw.w.ownerS.token],
    ["全体管理者（参加者でもある）", () => cw.w.admin.token],
  ])(
    "#151 AC-5 B-11: %s の書き込みは、W1〜W19 のすべてで 404 になり DB が変わらない",
    async (_n, token) => {
      await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
      const before = await archiveSnapshot();
      for (const w of writers()) {
        const res = await w.run(token());
        expect(res.status, w.label).toBe(404);
      }
      expect(await archiveSnapshot()).toEqual(before);
    },
  );
});
