// #151（151-b）B-12（続き）：案件の Repository の書き込み（再編集 W1・参加者の追加 W3・再開 W6・再編集の自動参加）の batch が、
// 事前の確認の後にアーカイブが確定したら CaseStateChangedError で取り消され、DB が 1 行も変わらない。
// 各行に対照を付ける：アーカイブの前に同じ呼び出しが成り立つことを確かめてから、アーカイブして同じ呼び出しが取り消されることを確かめる
// （入力の誤りで取り消されているだけ、という見逃しを防ぐ）。
// 終了（W5）・TODO（W7・W9）・添付（W12）は case.archive-race.db.test.ts で確かめる。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  archiveCaseRoom,
  archiveSnapshot,
} from "../../test/case-archive-fixtures";
import { casereqTraceId } from "../../test/case-request-fixtures";
import { setCaseStatus } from "../../test/case-participant-fixtures";
import {
  cleanupCaseRoomWorld,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import {
  CaseStateChangedError,
  withCases,
  type CaseRepository,
} from "./case.repository";

let cw: CaseRoomWorld;

beforeEach(async () => {
  cw = await setupCaseRoomWorld(1570);
});

afterEach(async () => {
  await cleanupCaseRoomWorld();
});

const present = <T>(value: T | null): T => {
  if (value === null) throw new Error("期待した案件の材料がありません");
  return value;
};

async function editInput(
  repository: CaseRepository,
  actorId: string,
  caseId: string,
  title: string,
  joinUserIds: readonly string[] = [],
) {
  const facts = present(await repository.findEditFacts({ caseId, actorId }));
  return {
    caseId,
    actorId,
    traceId: casereqTraceId(),
    basis: { version: facts.version },
    before: {
      title: facts.title,
      client: facts.client,
      departmentIds: facts.departmentIds,
    },
    title,
    joinUserIds,
  };
}

describe("#151 AC-5 B-12 W1 再編集（editCase）", () => {
  it("#151 AC-5 B-12: アーカイブの前は成り立ち、アーカイブの後は CaseStateChangedError で DB が変わらない", async () => {
    const actorId = cw.w.memberS2.id;
    await withCases(env, async (repository) => {
      await repository.editCase(
        await editInput(
          repository,
          actorId,
          cw.other.id,
          "[UNIT_TEST]151再編集の前",
        ),
      );
      const stale = await editInput(
        repository,
        actorId,
        cw.other.id,
        "[UNIT_TEST]151再編集の後",
      );
      await archiveCaseRoom(cw.other.roomId, cw.w.ownerS.id);
      const before = await archiveSnapshot();
      await expect(repository.editCase(stale)).rejects.toBeInstanceOf(
        CaseStateChangedError,
      );
      expect(await archiveSnapshot()).toEqual(before);
    });
  });

  it("#151 AC-5 B-12: 再編集の自動参加の挿入も、アーカイブの後は 1 行も残らない", async () => {
    const actorId = cw.w.memberS2.id;
    await withCases(env, async (repository) => {
      const input = await editInput(
        repository,
        actorId,
        cw.other.id,
        "[UNIT_TEST]151自動参加",
        [cw.w.admin.id],
      );
      await archiveCaseRoom(cw.other.roomId, cw.w.ownerS.id);
      const before = await archiveSnapshot();
      await expect(repository.editCase(input)).rejects.toBeInstanceOf(
        CaseStateChangedError,
      );
      expect(await archiveSnapshot()).toEqual(before);
    });
  });
});

describe("#151 AC-5 B-12 W3 参加者の追加（addParticipant）", () => {
  it("#151 AC-5 B-12: アーカイブの前は成り立ち、アーカイブの後は CaseStateChangedError で DB が変わらない", async () => {
    await withCases(env, async (repository) => {
      await repository.addParticipant({
        caseId: cw.other.id,
        actorId: cw.w.memberS2.id,
        userId: cw.w.memberS1.id,
        traceId: casereqTraceId(),
      });
      await archiveCaseRoom(cw.other.roomId, cw.w.ownerS.id);
      const before = await archiveSnapshot();
      await expect(
        repository.addParticipant({
          caseId: cw.other.id,
          actorId: cw.w.memberS2.id,
          userId: cw.w.memberD1.id,
          traceId: casereqTraceId(),
        }),
      ).rejects.toBeInstanceOf(CaseStateChangedError);
      expect(await archiveSnapshot()).toEqual(before);
    });
  });
});

describe("#151 AC-5 B-12 W6 再開（reopenCase）", () => {
  async function reopenInput(repository: CaseRepository) {
    const actorId = cw.w.memberS1.id;
    const facts = present(
      await repository.findReopenFacts({
        caseId: cw.closed.id,
        actorId,
        addUserIds: [],
        removeUserIds: [],
      }),
    );
    const recipientIds = await repository.listCaseNotifyRecipients(
      cw.closed.id,
      actorId,
    );
    return {
      caseId: cw.closed.id,
      actorId,
      version: facts.version,
      participantIds: facts.activeParticipantIds,
      addUserIds: [],
      removeUserIds: [],
      readRecipientIds: recipientIds,
      recipientIds,
      traceId: casereqTraceId(),
    };
  }

  it("#151 AC-5 B-12: アーカイブの前は成り立ち、アーカイブの後は CaseStateChangedError で DB が変わらない", async () => {
    await withCases(env, async (repository) => {
      await repository.reopenCase(await reopenInput(repository));
      await setCaseStatus(cw.closed.id, "closed");
      const stale = await reopenInput(repository);
      await archiveCaseRoom(cw.closed.roomId, cw.w.ownerS.id);
      const before = await archiveSnapshot();
      await expect(repository.reopenCase(stale)).rejects.toBeInstanceOf(
        CaseStateChangedError,
      );
      expect(await archiveSnapshot()).toEqual(before);
    });
  });
});
