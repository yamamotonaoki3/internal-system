// #151（151-b）B-5・B-6・B-7・B-12：アーカイブが事前の確認の後に確定したとき、案件の読み取り・書き込みの最後の SQL が結果を返さず、何も残さない。
// Service の判定（404・403）は先に通った前提で、Repository の最終の SQL を直接呼ぶ（割り込みの再現）。
//   B-5：案件の Repository の読み取り（概要・詳細・書き込みの判定の材料・一覧）が、アーカイブ中の案件を返さない
//   B-6：TODO の Repository の読み取りが、アーカイブ中の案件で not_found を返す
//   B-7：添付の Repository の一覧が not_found を返し、公開範囲の変更が AttachmentStateChangedError で何も残さない
//   B-12：書き込み（終了・TODO の追加・完了・削除・公開範囲の変更）の batch が取り消され、DB が変わらない
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  archiveCaseRoom,
  archiveSnapshot,
} from "../../test/case-archive-fixtures";
import {
  PUBLICATION,
  seedCaseAttachment,
  caseAttachmentIdAt,
} from "../../test/case-attachment-fixtures";
import { addCaseMember } from "../../test/case-fixtures";
import {
  cleanupCaseRoomWorld,
  seedRoomMessage,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { eventIdAt, insertTodo, todoIdAt } from "../../test/case-todo-fixtures";
import { casereqTraceId } from "../../test/case-request-fixtures";
import {
  AttachmentStateChangedError,
  withCaseAttachments,
} from "./case-attachment.repository";
import { withCaseTodos } from "./case-todo.repository";
import { CaseStateChangedError, withCases } from "./case.repository";

let cw: CaseRoomWorld;
let todoId: string;
let attachmentId: string;

beforeEach(async () => {
  cw = await setupCaseRoomWorld(1560);
  await addCaseMember(cw.open.roomId, cw.w.admin.id);
  const messageId = await seedRoomMessage(cw.open.roomId, cw.w.memberS1.id, 1);
  todoId = await insertTodo({
    id: todoIdAt(1),
    caseId: cw.open.id,
    title: "[UNIT_TEST]151レースTODO",
    createdBy: cw.w.memberS1.id,
  });
  attachmentId = await seedCaseAttachment({
    n: 1,
    roomId: cw.open.roomId,
    uploaderId: cw.w.memberS1.id,
    messageId,
  });
  await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
});

afterEach(async () => {
  await cleanupCaseRoomWorld();
});

describe("#151 AC-5 B-5 案件の Repository の読み取り", () => {
  it("#151 AC-5 B-5: 概要・詳細・書き込みの判定の材料・再開の材料が、参加者にも管理の資格を持つ人にも返らない", async () => {
    await withCases(env, async (repository) => {
      for (const actorId of [cw.w.memberS1.id, cw.w.admin.id, cw.w.ownerS.id]) {
        expect(
          await repository.findSummary({ actorId, caseId: cw.open.id }),
        ).toBeNull();
        expect(
          await repository.findDetailExtras({ actorId, caseId: cw.open.id }),
        ).toBe("not_found");
        expect(
          await repository.findWriteFacts({ actorId, caseId: cw.open.id }),
        ).toBeNull();
        expect(
          await repository.findReopenFacts({
            actorId,
            caseId: cw.open.id,
            addUserIds: [],
            removeUserIds: [],
          }),
        ).toBeNull();
      }
    });
  });

  it("#151 AC-5 B-5: 一覧は、アーカイブ中の案件を含めない（ほかの案件は残る）", async () => {
    await withCases(env, async (repository) => {
      for (const scope of ["all", "joined"] as const) {
        const page = await repository.list({
          actorId: cw.w.admin.id,
          scope,
          status: "active",
          limit: 50,
        });
        expect(page.items.map((i) => i.id)).not.toContain(cw.open.id);
      }
      const page = await repository.list({
        actorId: cw.w.admin.id,
        scope: "all",
        status: "active",
        limit: 50,
      });
      expect(page.items.map((i) => i.id)).toContain(cw.other.id);
    });
  });
});

describe("#151 AC-5 B-6 TODO の Repository の読み取り", () => {
  it("#151 AC-5 B-6: 一覧・履歴・削除済み・書き込みの判定の材料が、参加者にも返らない", async () => {
    await withCaseTodos(env, async (repository) => {
      const viewerId = cw.w.memberS1.id;
      expect(
        await repository.listTodos({
          caseId: cw.open.id,
          viewerId,
          limit: 20,
          cursor: null,
        }),
      ).toBe("not_found");
      expect(
        await repository.findTodoWriteFacts({
          caseId: cw.open.id,
          actorId: viewerId,
          todoId,
        }),
      ).toBeNull();
    });
  });
});

describe("#151 AC-5 B-7 添付の Repository", () => {
  it("#151 AC-5 B-7: 一覧は not_found、変更の判定の材料は null", async () => {
    await withCaseAttachments(env, async (repository) => {
      expect(
        await repository.listCaseAttachments({
          caseId: cw.open.id,
          viewerId: cw.w.memberS1.id,
          limit: 20,
          cursor: null,
        }),
      ).toBe("not_found");
      expect(
        await repository.findAttachmentListFacts({
          caseId: cw.open.id,
          actorId: cw.w.memberS1.id,
        }),
      ).toBeNull();
    });
  });
});

describe("#151 AC-5 B-12 書き込みの batch は、アーカイブ後は取り消される", () => {
  it("#151 AC-5 B-12: 終了は CaseStateChangedError で、DB が変わらない", async () => {
    const before = await archiveSnapshot();
    await withCases(env, async (repository) => {
      await expect(
        repository.closeCase({
          caseId: cw.open.id,
          actorId: cw.w.memberS1.id,
          version: 1,
          // 宛先は、有効な参加者から操作者を除いた集合（これが違うと、アーカイブと関係なく取り消されてしまう）
          recipientIds: [cw.w.memberD1.id, cw.w.admin.id],
          traceId: casereqTraceId(),
        }),
      ).rejects.toBeInstanceOf(CaseStateChangedError);
    });
    expect(await archiveSnapshot()).toEqual(before);
  });

  it("#151 AC-5 B-12: TODO の追加・完了・削除は CaseStateChangedError で、DB が変わらない", async () => {
    const before = await archiveSnapshot();
    await withCaseTodos(env, async (repository) => {
      const actorId = cw.w.memberS1.id;
      await expect(
        repository.addTodo({
          caseId: cw.open.id,
          actorId,
          todoId: todoIdAt(9),
          eventId: eventIdAt(9),
          title: "[UNIT_TEST]151追加",
          assigneeId: null,
        }),
      ).rejects.toBeInstanceOf(CaseStateChangedError);
      await expect(
        repository.completeTodo({
          caseId: cw.open.id,
          actorId,
          todoId,
          eventId: eventIdAt(10),
        }),
      ).rejects.toBeInstanceOf(CaseStateChangedError);
      await expect(
        repository.deleteTodo({
          caseId: cw.open.id,
          actorId,
          todoId,
          eventId: eventIdAt(11),
        }),
      ).rejects.toBeInstanceOf(CaseStateChangedError);
    });
    expect(await archiveSnapshot()).toEqual(before);
  });

  it("#151 AC-5 B-7・B-12: 添付の公開範囲の変更は AttachmentStateChangedError で、何も残らない", async () => {
    const before = await archiveSnapshot();
    await withCaseAttachments(env, async (repository) => {
      await expect(
        repository.changeVisibility({
          attachmentId: caseAttachmentIdAt(1),
          actorId: cw.w.memberS1.id,
          caseId: cw.open.id,
          before: PUBLICATION.participantsOnly,
          after: PUBLICATION.publicArchive,
          traceId: casereqTraceId(),
        }),
      ).rejects.toBeInstanceOf(AttachmentStateChangedError);
    });
    expect(attachmentId).toBe(caseAttachmentIdAt(1));
    expect(await archiveSnapshot()).toEqual(before);
  });
});
