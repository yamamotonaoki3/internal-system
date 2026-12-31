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
import { setReauthenticated } from "../../test/message-modify-fixtures";
import { noReselectBody } from "../../test/case-reopen-fixtures";
import { insertTodo, todoIdAt } from "../../test/case-todo-fixtures";

let cw: CaseRoomWorld;
let todoId: string;
let deletedTodoId: string;
let doneTodoId: string;
let messageId: string;
let replyId: string;
let attachmentId: string;
let ownAttachmentId: string;
let keysAtStart: string[];

type Actor = { id: string; token: string };

type Writer = {
  /** 表の行 ID と名前 */
  label: string;
  /** 対照（アーカイブの前）で成功とみなす状態コード。404 や 422 などの拒否は含めない */
  ok: number[];
  /** 対照で呼ぶ人（既定は全体管理者）。作った人しか操作できないもの・管理者が最後の 1 人でないものは、一般の参加者にする */
  as?: () => Actor;
  /** 対照の前に整える状態（再開は終了した案件だけが対象、など） */
  prepare?: () => Promise<void>;
  run: (actor: Actor) => Response | Promise<Response>;
};

const base = () => `${CASES_BASE}/${cw.open.id}`;
const call = (
  method: string,
  path: (actor: Actor) => string,
  body?: unknown,
): ((actor: Actor) => Promise<Response>) => {
  return (actor) =>
    apiRequest(method, path(actor), { token: actor.token, body });
};

const closeCase = async () => {
  const res = await apiRequest("POST", `${base()}/close`, {
    token: cw.w.admin.token,
  });
  expect(res.status).toBe(200);
};

/** 有効な本文・対象で、案件の部屋に書き込む呼び出し。ok は対照の成功の状態コード */
const writers = (): Writer[] => [
  {
    label: "W1 再編集",
    ok: [200],
    run: call("PATCH", base, {
      version: 1,
      title: "[UNIT_TEST]151変更後の件名",
    }),
  },
  {
    label: "W2 納期",
    ok: [200],
    run: call("PATCH", () => `${base()}/due-date`, { dueDate: "2099-12-31" }),
  },
  {
    label: "W3 参加者の追加",
    ok: [200, 201],
    run: (actor) =>
      apiRequest("POST", `${base()}/participants`, {
        token: actor.token,
        body: { userId: cw.w.memberS2.id },
      }),
  },
  {
    label: "W4 参加者の削除（ほかの参加者）",
    ok: [200, 204],
    run: call("DELETE", () => `${base()}/participants/${cw.w.memberD1.id}`),
  },
  {
    label: "W4 参加者の退出（本人）",
    ok: [200, 204],
    as: () => cw.w.memberS1,
    run: call("DELETE", (actor) => `${base()}/participants/${actor.id}`),
  },
  {
    label: "W5 終了",
    ok: [200],
    run: call("POST", () => `${base()}/close`),
  },
  {
    label: "W6 再開",
    ok: [200],
    prepare: closeCase,
    run: async (actor) =>
      apiRequest("POST", `${base()}/reopen`, {
        token: actor.token,
        body: await noReselectBody(cw.open.id),
      }),
  },
  {
    label: "W7 TODO の作成",
    ok: [200, 201],
    run: call("POST", () => `${base()}/todos`, {
      title: "[UNIT_TEST]151新しいTODO",
    }),
  },
  {
    label: "W8 TODO の変更",
    ok: [200],
    run: call("PATCH", () => `${base()}/todos/${todoId}`, {
      version: 1,
      title: "[UNIT_TEST]151変更後のTODO",
    }),
  },
  {
    label: "W9 TODO の完了",
    ok: [200],
    run: call("POST", () => `${base()}/todos/${todoId}/complete`, {
      version: 1,
    }),
  },
  {
    label: "W9 TODO の未完了",
    ok: [200],
    run: call("POST", () => `${base()}/todos/${doneTodoId}/uncomplete`, {
      version: 1,
    }),
  },
  {
    label: "W10 TODO の削除",
    ok: [200, 204],
    run: call("DELETE", () => `${base()}/todos/${todoId}`, { version: 1 }),
  },
  {
    label: "W11 TODO の復元",
    ok: [200],
    run: call("POST", () => `${base()}/todos/${deletedTodoId}/restore`, {
      version: 1,
    }),
  },
  {
    label: "W12 添付の公開範囲の変更",
    ok: [200],
    run: call("PATCH", () => `/api/attachments/${attachmentId}`, {
      publicationVisibility: "public_archive",
    }),
  },
  {
    label: "W13 部屋：投稿",
    ok: [200, 201],
    run: call("POST", () => `/api/rooms/${cw.open.roomId}/messages`, {
      body: "[UNIT_TEST]151アーカイブ後の投稿",
    }),
  },
  {
    label: "W14 部屋：返信",
    ok: [200, 201],
    run: call("POST", () => `/api/messages/${messageId}/replies`, {
      body: "[UNIT_TEST]151アーカイブ後の返信",
    }),
  },
  {
    label: "W15 部屋：編集",
    ok: [200],
    as: () => cw.w.memberS1,
    run: call("PATCH", () => `/api/messages/${replyId}`, {
      body: "[UNIT_TEST]151アーカイブ後の編集",
    }),
  },
  {
    label: "W16 部屋：削除",
    ok: [200, 204],
    as: () => cw.w.memberS1,
    // 削除は再認証が要る
    prepare: () => setReauthenticated(cw.w.memberS1.token, 60_000),
    run: call("DELETE", () => `/api/messages/${replyId}`),
  },
  {
    label: "W17 部屋：リアクション",
    ok: [200, 201],
    run: call("POST", () => `/api/messages/${messageId}/reactions`, {
      kind: "stamp",
      value: "like",
    }),
  },
  {
    label: "W18 部屋：添付のアップロード",
    ok: [200, 201],
    run: (actor) =>
      uploadFile(
        { kind: "room", roomId: cw.open.roomId },
        "[UNIT_TEST]151アップロード.txt",
        TEXT_BYTES,
        actor.token,
      ),
  },
  {
    label: "W18 部屋：添付の削除",
    ok: [200, 204],
    as: () => cw.w.memberS1,
    // 削除は再認証が要る
    prepare: () => setReauthenticated(cw.w.memberS1.token, 60_000),
    run: call("DELETE", () => `/api/attachments/${ownAttachmentId}`),
  },
  {
    label: "W19 既読の位置（部屋）",
    ok: [200, 204],
    run: call("PUT", () => `/api/rooms/${cw.open.roomId}/read-position`, {
      lastReadMessageId: messageId,
    }),
  },
  {
    label: "W19 既読の位置（スレッド）",
    ok: [200, 204],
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
  // 添付の削除は、投稿した本人の投稿の添付だけが対象（W18 の対照を成功させるため、本人の投稿に付ける）
  const ownMessageId = await seedRoomMessage(
    cw.open.roomId,
    cw.w.memberS1.id,
    3,
  );
  ownAttachmentId = await insertAttachmentRow({
    roomId: cw.open.roomId,
    uploaderId: cw.w.memberS1.id,
    messageId: ownMessageId,
    sizeBytes: TEXT_BYTES.length,
  });
  await bucket().put(`attachments/${ownAttachmentId}`, TEXT_BYTES);
  todoId = await insertTodo({
    id: todoIdAt(1),
    caseId: cw.open.id,
    title: "[UNIT_TEST]151TODO",
    createdBy: cw.w.memberS1.id,
  });
  doneTodoId = await insertTodo({
    id: todoIdAt(3),
    caseId: cw.open.id,
    title: "[UNIT_TEST]151完了済みTODO",
    createdBy: cw.w.memberS1.id,
    isDone: true,
    completedAssigneeId: cw.w.memberS1.id,
    completedAssigneeName: "テスト担当",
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

describe("#151 AC-5 B-11 対照：アーカイブの前は、有効な本文・対象・呼ぶ人で書き込みが成功し、DB が変わる", () => {
  it.each(writers().map((w) => w.label))(
    "#151 AC-5 B-11 対照: %s は、アーカイブの前は呼び出しが成功し、DB が変わる",
    async (label) => {
      const writer = writers().find((w) => w.label === label);
      if (writer === undefined) throw new Error(label);
      await writer.prepare?.();
      const before = await archiveSnapshot();
      const res = await writer.run(writer.as?.() ?? cw.w.admin);
      expect(writer.ok, label).toContain(res.status);
      expect(await archiveSnapshot(), label).not.toEqual(before);
    },
  );
});

describe("#151 AC-5 B-11 アーカイブ中の案件への書き込みは 404（DB は変わらない）", () => {
  it.each([
    ["一般の参加者", () => cw.w.memberS1],
    ["担当部署のオーナー", () => cw.w.ownerS],
    ["全体管理者（参加者でもある）", () => cw.w.admin],
  ])(
    "#151 AC-5 B-11: %s の書き込みは、W1〜W19 のすべてで 404 になり DB が変わらない",
    async (_n, actor) => {
      await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
      const before = await archiveSnapshot();
      for (const w of writers()) {
        const res = await w.run(actor());
        expect(res.status, w.label).toBe(404);
      }
      expect(await archiveSnapshot()).toEqual(before);
    },
  );
});
