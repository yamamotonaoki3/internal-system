// #151（151-b）W27：アーカイブの最初の判定・宛先の読み取りの「直後」、書き込みの「前」に別の要求が状態を変えても、
// batch の前提で止まり、Service が読み直して正しい応答にする。
//   - 宛先（参加者）が1回だけ変わった → 宛先を読み直して1回だけやり直し、200 になる（通知は新しい宛先に出る）
//   - 宛先が変わり続けた（2回続けて前提が崩れた）→ 409 RETRY_CONFLICT_MESSAGE。何も残らない
//   - 別の要求が先にアーカイブした → 409 reason "archived"。記録は1件のまま
//   - 管理の資格を失った（オーナーの割り当てがなくなった）→ 404 または 403 で、何も残らない
// 権限の判定は本物。書き込みの前の割り込みは、Repository の archive を包んで差し込む。データは架空（testuser_casereq_・[UNIT_TEST]）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  archiveCaseRoom,
  archiveEventsOf,
  archiveSnapshot,
  caseArchiveNotifications,
} from "../../test/case-archive-fixtures";
import { addCaseMember } from "../../test/case-fixtures";
import {
  cleanupCaseRoomWorld,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { removeOwner } from "../../test/case-request-fixtures";
import { insertUser } from "../../test/role-fixtures";
import { withCaseArchives } from "../db/case-archive.repository";
import type { CaseArchiveRepository } from "../db/case-archive.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { RETRY_CONFLICT_MESSAGE } from "./channel-manage.service";
import { createCaseArchiveService } from "./case-archive.service";

let cw: CaseRoomWorld;

const actorOf = () => ({
  userId: cw.w.ownerS.id,
  traceId: "test-trace-151",
  // 再認証の直後（期限内）
  reauthenticatedAt: new Date().toISOString(),
});

/** archive の呼び出しの前に interrupt を差し込む（呼び出しの回数は 1 から数える） */
async function run(interrupt: (call: number) => Promise<void>) {
  return withCaseArchives(env, (repository) =>
    withRoleAssignments(env, async (roles) => {
      let calls = 0;
      const wrapped: CaseArchiveRepository = {
        ...repository,
        async archive(input) {
          calls += 1;
          await interrupt(calls);
          return repository.archive(input);
        },
      };
      return createCaseArchiveService(wrapped, roles).archive(
        actorOf(),
        cw.open.id,
        { reason: "[UNIT_TEST]151割り込み" },
      );
    }),
  );
}

async function expectApp(promise: Promise<unknown>, status: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(status);
  return error as AppError;
}

beforeEach(async () => {
  cw = await setupCaseRoomWorld(1570);
});

afterEach(async () => {
  await cleanupCaseRoomWorld();
});

describe("#151 W27 アーカイブの読み直しと再試行", () => {
  it("#151 W27: 宛先が1回だけ変わっても、読み直して1回やり直し、新しい宛先に通知して成功する", async () => {
    let added = "";
    const result = await run(async (call) => {
      if (call !== 1) return;
      added = await insertUser("testuser_151_late", cw.w.deptS.id);
      await addCaseMember(cw.open.roomId, added);
    });
    expect(result.id).toBe(cw.open.id);
    const recipients = (await caseArchiveNotifications(cw.open.roomId)).map(
      (n) => n.user_id,
    );
    expect(recipients).toContain(added);
    expect(await archiveEventsOf(cw.open.roomId)).toHaveLength(1);
  });

  it("#151 W27: 宛先が続けて変わると 409（やり直しの上限）。何も残らない", async () => {
    const before = await archiveSnapshot();
    const lateIds: string[] = [];
    const error = await expectApp(
      run(async (call) => {
        const id = await insertUser(`testuser_151_late${call}`, cw.w.deptS.id);
        lateIds.push(id);
        await addCaseMember(cw.open.roomId, id);
      }),
      "CONFLICT",
    );
    expect(error.message).toBe(RETRY_CONFLICT_MESSAGE);
    expect(lateIds).toHaveLength(2);
    expect(await archiveEventsOf(cw.open.roomId)).toHaveLength(0);
    // 追加した参加者以外（通知・記録・監査）は増えない
    const after = await archiveSnapshot();
    expect(after.events).toEqual(before.events);
    expect(after.notifications).toEqual(before.notifications);
    expect(after.audits).toEqual(before.audits);
  });

  it("#151 W27: 別の要求が先にアーカイブしたら、409 reason archived。記録は1件のまま", async () => {
    const error = await expectApp(
      run(async () => {
        await archiveCaseRoom(cw.open.roomId, cw.w.admin.id);
      }),
      "CONFLICT",
    );
    expect(error.details).toMatchObject({ reason: "archived" });
    expect(await archiveEventsOf(cw.open.roomId)).toHaveLength(1);
  });

  it("#151 W27: 管理の資格（オーナーの割り当て）を失った直後の要求は、何も残さず 403 か 404", async () => {
    const before = await archiveSnapshot();
    const error = await run(async () => {
      await removeOwner(cw.w.ownerS.id, cw.w.deptS.id);
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AppError);
    expect(["FORBIDDEN", "NOT_FOUND"]).toContain((error as AppError).code);
    expect(await archiveSnapshot()).toEqual(before);
  });
});
