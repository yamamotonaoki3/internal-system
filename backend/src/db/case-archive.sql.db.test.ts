// #151（151-b）5-1 AC-22、EP-5-21：案件のアーカイブの Repository（case-archive.repository.ts の findArchiveFacts・listNotifyRecipients・archive と
// case-archive.sql.ts の caseArchiveStatements）を、マイグレーション済みの D1 で確かめる。
// SQL の条件・前提の確認（#196 の assertStatement）・原子性・宛先は DB の層でしか見られない（計画 B-2 の DB の行）。
// 期待値は計画 151-b と C-245 から決める：
//   前提：案件があり、部屋が使用中（アーカイブ中でも削除中でもない）、操作者が管理の資格を持つ（有効な全体管理者・担当部署のどれかの有効なオーナー）、
//         宛先（有効な参加者で操作者以外）が読んだ集合と同じ。崩れていれば CaseStateChangedError で、監査・通知・記録・UPDATE のどれも残らない
//   成功：監査 case.archive（detail { hasReason }）1件・通知 case.archived（room_id は部屋、target_id は記録の ID）・記録1件・部屋の deleted_at/deleted_by・版+1
// 契約（実装前の仮置き。実装の担当へ）：backend/src/db/case-archive.repository.ts
//   withCaseArchives(env, (repository) => …)・repository.findArchiveFacts(caseId, actorId): Promise<CaseArchiveFacts | null>
//     CaseArchiveFacts = { caseId, roomId, archived: boolean, purging: boolean, isParticipant: boolean, canManage: boolean }
//   repository.listNotifyRecipients(caseId, actorId): Promise<string[]>（有効な参加者で操作者以外。ID の昇順）
//   repository.archive({ caseId, actorId, reason: string | null, eventId, recipientIds, traceId }): Promise<{ archivedAt: string }>
//     前提が崩れたら CaseStateChangedError（case.repository.ts から公開）
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  archiveCaseRoom,
  archiveEventsOf,
  archiveSnapshot,
  caseArchiveAudits,
  caseArchiveNotifications,
  channelState,
} from "../../test/case-archive-fixtures";
import {
  addCaseMember,
  joinedAt,
  removeCaseMember,
} from "../../test/case-fixtures";
import {
  cleanupCaseRoomWorld,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import {
  casereqTraceId,
  removeGlobalAdmin,
  removeOwner,
  setUserActive,
} from "../../test/case-request-fixtures";
import { newUlid } from "../lib/ulid";
import { withCaseArchives } from "./case-archive.repository";
import { CaseStateChangedError } from "./case.repository";

let cw: CaseRoomWorld;

async function recipientsFor(caseId: string, actorId: string) {
  return withCaseArchives(env, (r) => r.listNotifyRecipients(caseId, actorId));
}

async function archive(
  caseId: string,
  actorId: string,
  options: { reason?: string | null; recipientIds?: string[] } = {},
) {
  const recipientIds =
    options.recipientIds ?? (await recipientsFor(caseId, actorId));
  return withCaseArchives(env, (r) =>
    r.archive({
      caseId,
      actorId,
      reason: options.reason ?? null,
      eventId: newUlid(),
      recipientIds,
      traceId: casereqTraceId(),
    }),
  );
}

beforeEach(async () => {
  cw = await setupCaseRoomWorld(1520);
});

afterEach(async () => {
  await cleanupCaseRoomWorld();
});

describe("#151 AC-2 B-2 アーカイブの batch（成功）", () => {
  it("#151 AC-2 B-2: 監査1件・通知（宛先ごとに1件）・記録1件・部屋の状態が、同じ batch で残る", async () => {
    const result = await archive(cw.open.id, cw.w.ownerS.id, {
      reason: "[UNIT_TEST]151DB理由",
    });
    const state = await channelState(cw.open.roomId);
    expect(state.deleted_at).toBe(result.archivedAt);
    expect(state.deleted_by).toBe(cw.w.ownerS.id);
    const [event] = await archiveEventsOf(cw.open.roomId);
    expect(event).toMatchObject({
      archived_by: cw.w.ownerS.id,
      reason: "[UNIT_TEST]151DB理由",
      restored_at: null,
    });
    const audits = await caseArchiveAudits(cw.open.id);
    expect(audits).toHaveLength(1);
    expect(JSON.parse(audits[0]?.detail ?? "null")).toEqual({
      hasReason: true,
    });
    const notifications = await caseArchiveNotifications(cw.open.roomId);
    expect(notifications.map((n) => n.user_id).sort()).toEqual(
      [cw.w.memberS1.id, cw.w.memberD1.id].sort(),
    );
    expect(notifications.every((n) => n.target_id === event?.id)).toBe(true);
  });

  it("#151 AC-2 B-2: 対象でない案件・部屋・アーカイブの記録が別にあっても、対象の案件だけが変わる（相関の条件が常に真にならない）", async () => {
    // 別の案件はすでにアーカイブ済み（開いている記録がある）。対象は進行中の案件
    await archiveCaseRoom(
      cw.other.roomId,
      cw.w.ownerS.id,
      "[UNIT_TEST]別の案件",
    );
    const otherBefore = await channelState(cw.other.roomId);
    const closedBefore = await channelState(cw.closed.roomId);
    await archive(cw.open.id, cw.w.ownerS.id);
    expect(await channelState(cw.other.roomId)).toEqual(otherBefore);
    expect(await channelState(cw.closed.roomId)).toEqual(closedBefore);
    expect(await archiveEventsOf(cw.other.roomId)).toHaveLength(1);
    expect(await archiveEventsOf(cw.open.roomId)).toHaveLength(1);
    expect(await caseArchiveAudits(cw.other.id)).toEqual([]);
  });

  it("#151 AC-2 B-2: 参加者が120人でも（通知119件）、1回の batch で成り立つ", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 118; i += 1) {
      const loginId = `testuser_151bulk_${String(i).padStart(3, "0")}`;
      const { insertUser } = await import("../../test/role-fixtures");
      const id = await insertUser(loginId, cw.w.deptS.id);
      await addCaseMember(cw.open.roomId, id, joinedAt(40 + i));
      ids.push(id);
    }
    await archive(cw.open.id, cw.w.ownerS.id);
    expect(await caseArchiveNotifications(cw.open.roomId)).toHaveLength(
      ids.length + 2,
    );
  });
});

describe("#151 AC-2 B-2 前提が崩れたとき、どれも残らない", () => {
  async function expectUntouched(
    run: () => Promise<unknown>,
    beforeAction: () => Promise<void> = async () => undefined,
  ) {
    await beforeAction();
    const before = await archiveSnapshot();
    await expect(run()).rejects.toBeInstanceOf(CaseStateChangedError);
    expect(await archiveSnapshot()).toEqual(before);
  }

  it("#151 AC-2 B-2: 宛先を読んだ後に参加者が増えると、取り消される（監査・通知・記録・UPDATE のどれも残らない）", async () => {
    const recipientIds = await recipientsFor(cw.open.id, cw.w.ownerS.id);
    await addCaseMember(cw.open.roomId, cw.w.memberS2.id);
    await expectUntouched(() =>
      archive(cw.open.id, cw.w.ownerS.id, { recipientIds }),
    );
  });

  it("#151 AC-2 B-2: 宛先を読んだ後に参加者が外れると、取り消される", async () => {
    const recipientIds = await recipientsFor(cw.open.id, cw.w.ownerS.id);
    await removeCaseMember(cw.open.roomId, cw.w.memberD1.id);
    await expectUntouched(() =>
      archive(cw.open.id, cw.w.ownerS.id, { recipientIds }),
    );
  });

  it("#151 AC-2 B-2: 宛先を読んだ後に参加者が無効になると、取り消される", async () => {
    const recipientIds = await recipientsFor(cw.open.id, cw.w.ownerS.id);
    await setUserActive(cw.w.memberD1.id, false);
    await expectUntouched(() =>
      archive(cw.open.id, cw.w.ownerS.id, { recipientIds }),
    );
  });

  it("#151 AC-2 B-2: 読んだ後にオーナーの割り当てが外れると（資格を失うと）、取り消される", async () => {
    const recipientIds = await recipientsFor(cw.open.id, cw.w.ownerS.id);
    await removeOwner(cw.w.ownerS.id, cw.w.deptS.id);
    await expectUntouched(() =>
      archive(cw.open.id, cw.w.ownerS.id, { recipientIds }),
    );
  });

  it("#151 AC-2 B-2: 読んだ後に全体管理者でなくなると、取り消される", async () => {
    const recipientIds = await recipientsFor(cw.open.id, cw.w.admin.id);
    await removeGlobalAdmin(cw.w.admin.id);
    await expectUntouched(() =>
      archive(cw.open.id, cw.w.admin.id, { recipientIds }),
    );
  });

  it("#151 AC-2 B-2: 読んだ後に操作者が無効になると、取り消される", async () => {
    const recipientIds = await recipientsFor(cw.open.id, cw.w.ownerS.id);
    await setUserActive(cw.w.ownerS.id, false);
    await expectUntouched(() =>
      archive(cw.open.id, cw.w.ownerS.id, { recipientIds }),
    );
  });

  it("#151 AC-2 B-2: 読んだ後に先にアーカイブされると、取り消される（記録は先の1件のまま）", async () => {
    const recipientIds = await recipientsFor(cw.open.id, cw.w.ownerS.id);
    await archiveCaseRoom(cw.open.roomId, cw.w.admin.id);
    await expectUntouched(() =>
      archive(cw.open.id, cw.w.ownerS.id, { recipientIds }),
    );
    expect(await archiveEventsOf(cw.open.roomId)).toHaveLength(1);
  });

  it("#151 AC-2 B-2: 削除中（物理削除の受付済み）の部屋は、取り消される", async () => {
    const recipientIds = await recipientsFor(cw.open.id, cw.w.ownerS.id);
    await archiveCaseRoom(cw.open.roomId, cw.w.admin.id);
    await env.DB.prepare(
      "UPDATE channels SET deleted_at = NULL, deleted_by = NULL WHERE room_id = ?",
    )
      .bind(cw.open.roomId)
      .run();
    await env.DB.prepare(
      "INSERT INTO channel_purges (room_id, request_id, visibility, requested_by, requested_at, completed_at, lease_until, lease_token, last_attempted_at, guard_room_id, guard_archived_at) VALUES (?, ?, 'private', ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)",
    )
      .bind(
        cw.open.roomId,
        newUlid(),
        cw.w.admin.id,
        "2026-11-18T01:00:00.000Z",
      )
      .run();
    await expectUntouched(() =>
      archive(cw.open.id, cw.w.ownerS.id, { recipientIds }),
    );
    await env.DB.prepare("DELETE FROM channel_purges WHERE room_id = ?")
      .bind(cw.open.roomId)
      .run();
  });

  it("#151 AC-2 B-2: 案件がなければ（行が消えた場合）、取り消されるか、専用のエラーになる（成功にしない）", async () => {
    const missing = cw.open.id.replace(/.$/, "Z");
    await expect(
      archive(missing, cw.w.ownerS.id, { recipientIds: [] }),
    ).rejects.toBeDefined();
  });
});

describe("#151 AC-2 B-2 判定の材料（findArchiveFacts）", () => {
  it("#151 AC-2 B-2: 参加者・管理の資格・アーカイブ中かを、同じ時点で返す。案件がなければ null", async () => {
    const facts = (caseId: string, actorId: string) =>
      withCaseArchives(env, (r) => r.findArchiveFacts(caseId, actorId));
    expect(await facts(cw.open.id, cw.w.ownerS.id)).toMatchObject({
      caseId: cw.open.id,
      roomId: cw.open.roomId,
      archived: false,
      purging: false,
      isParticipant: false,
      canManage: true,
    });
    expect(await facts(cw.open.id, cw.w.memberS1.id)).toMatchObject({
      isParticipant: true,
      canManage: false,
    });
    expect(await facts(cw.open.id, cw.w.ownerD.id)).toMatchObject({
      isParticipant: false,
      canManage: false,
    });
    expect(await facts(cw.open.id, cw.w.admin.id)).toMatchObject({
      canManage: true,
    });
    await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
    expect(await facts(cw.open.id, cw.w.ownerS.id)).toMatchObject({
      archived: true,
      canManage: true,
    });
    expect(
      await facts(cw.open.id.replace(/.$/, "Z"), cw.w.ownerS.id),
    ).toBeNull();
  });
});

// #551（151-b）変異検査で残った変異を捉える（case-archive.repository.ts 56・92 行）。
describe("#551 B-2 判定の材料の purging と、案件の行が無いときの専用のエラー", () => {
  it("#551 B-2: 物理削除の最中（アーカイブ中で、削除の受付が完了していない）の部屋は、purging が真（物理削除の最中は管理の資格を持つ人にだけ見える、の材料）", async () => {
    await archiveCaseRoom(cw.open.roomId, cw.w.admin.id);
    await env.DB.prepare(
      "INSERT INTO channel_purges (room_id, request_id, visibility, requested_by, requested_at, completed_at, lease_until, lease_token, last_attempted_at, guard_room_id, guard_archived_at) VALUES (?, ?, 'private', ?, ?, NULL, NULL, NULL, NULL, NULL, NULL)",
    )
      .bind(
        cw.open.roomId,
        newUlid(),
        cw.w.admin.id,
        "2026-12-29T01:00:00.000Z",
      )
      .run();
    try {
      const facts = (actorId: string) =>
        withCaseArchives(env, (r) => r.findArchiveFacts(cw.open.id, actorId));
      expect(await facts(cw.w.ownerS.id)).toMatchObject({
        archived: true,
        purging: true,
        canManage: true,
      });
      expect(await facts(cw.w.memberS1.id)).toMatchObject({
        purging: true,
        isParticipant: true,
        canManage: false,
      });
    } finally {
      await env.DB.prepare("DELETE FROM channel_purges WHERE room_id = ?")
        .bind(cw.open.roomId)
        .run();
    }
  });

  it("#551 B-2: 読む前に案件の行が無い（消えた）ときは、CaseStateChangedError（型の誤りの 500 にしない）で、どれも残らない", async () => {
    const missing = cw.open.id.replace(/.$/, "Z");
    const before = await archiveSnapshot();
    await expect(
      archive(missing, cw.w.ownerS.id, { recipientIds: [] }),
    ).rejects.toBeInstanceOf(CaseStateChangedError);
    expect(await archiveSnapshot()).toEqual(before);
  });
});
