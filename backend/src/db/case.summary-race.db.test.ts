// #151（151-b）R2：案件の概要・一覧・検索が、行（アーカイブの除外）と担当部署を、同じ時点で読む。
// 行の読み取りと担当部署の読み取りが別の文だと、間にアーカイブ・担当部署の付け替えが確定したとき、古い行と新しい部署が1つの応答に混ざる。
// 2番目の読み取りの直前に、アーカイブと担当部署の付け替えを確定させ（割り込み）、応答が混ざっていないことを確かめる。
// 1つの文で読めていれば、割り込みの時点がそもそも来ない（応答は読んだ時点の状態のまま）。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { archiveCaseRoom } from "../../test/case-archive-fixtures";
import {
  cleanupCaseRoomWorld,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { createCaseRepository } from "./case.repository";
import { withDatabase } from "./database";

let cw: CaseRoomWorld;

beforeEach(async () => {
  cw = await setupCaseRoomWorld(1580);
});

afterEach(async () => {
  await cleanupCaseRoomWorld();
});

/** 2番目の読み取り（文の実行・batch）の直前に、1回だけ interrupt を実行する D1 */
function interruptBeforeSecondRead(
  real: D1Database,
  interrupt: () => Promise<void>,
) {
  const state = { reads: 0, interrupted: false };
  const patch = (statement: D1PreparedStatement) => {
    for (const method of ["all", "raw", "first", "run"] as const) {
      const original = (
        statement[method] as (...args: unknown[]) => Promise<unknown>
      ).bind(statement);
      (statement as unknown as Record<string, unknown>)[method] = async (
        ...args: unknown[]
      ) => {
        state.reads += 1;
        if (state.reads === 2 && !state.interrupted) {
          state.interrupted = true;
          await interrupt();
        }
        return original(...args);
      };
    }
    const bind = statement.bind.bind(statement);
    statement.bind = (...values: unknown[]) => patch(bind(...values));
    return statement;
  };
  const db = new Proxy(real, {
    get(target, property, receiver) {
      if (property === "prepare")
        return (query: string) => patch(target.prepare(query));
      if (property === "batch")
        return async (statements: D1PreparedStatement[]) => {
          state.reads += 1;
          if (state.reads === 2 && !state.interrupted) {
            state.interrupted = true;
            await interrupt();
          }
          return real.batch(statements);
        };
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db, state };
}

/** 対象の案件をアーカイブし、担当部署を deptD に付け替える（先に読んだ行と、後から読む部署が食い違うようにする） */
async function archiveAndMove(roomId: string, caseId: string) {
  await archiveCaseRoom(roomId, cw.w.ownerS.id);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM case_departments WHERE case_id = ?").bind(
      caseId,
    ),
    env.DB.prepare(
      "INSERT INTO case_departments (case_id, department_id) VALUES (?, ?)",
    ).bind(caseId, cw.w.deptD.id),
  ]);
}

const repositoryOver = (db: D1Database) =>
  withDatabase({ ...env, DB: db } as Env, async (drizzleDb) =>
    createCaseRepository(drizzleDb),
  );

describe("#151 AC-3 R2 行と担当部署を同じ時点で読む", () => {
  it("#151 AC-3 R2: 概要：行を読んだ後にアーカイブ・部署の付け替えが確定しても、古い行に新しい部署が混ざらない", async () => {
    const { db } = interruptBeforeSecondRead(env.DB, () =>
      archiveAndMove(cw.open.roomId, cw.open.id),
    );
    const repository = await repositoryOver(db);
    const summary = await repository.findSummary({
      actorId: cw.w.memberS1.id,
      caseId: cw.open.id,
    });
    // 行と部署を 1 回の読み取りで読むので、読んだ時点の状態（アーカイブ前・担当部署は deptS）がそろって返る。混ざった応答（行は見えるのに部署が deptD）は返さない
    expect(summary).not.toBeNull();
    expect(summary?.departments.map((d) => d.id)).toEqual([cw.w.deptS.id]);
  });

  it("#151 AC-3 R2: 一覧：読んだ時点の行と部署が揃う（混ざらない）", async () => {
    const { db } = interruptBeforeSecondRead(env.DB, () =>
      archiveAndMove(cw.open.roomId, cw.open.id),
    );
    const repository = await repositoryOver(db);
    const page = await repository.list({
      actorId: cw.w.memberS1.id,
      scope: "joined",
      status: "active",
      limit: 20,
    });
    const item = page.items.find((i) => i.id === cw.open.id);
    expect(item).toBeDefined();
    expect(item?.departments.map((d) => d.id)).toEqual([cw.w.deptS.id]);
  });

  it("#151 AC-3 R2: 確定の後の取得：概要は null、一覧は後ろの見える行でページを作る（件数・次ページが崩れない）", async () => {
    await archiveAndMove(cw.open.roomId, cw.open.id);
    const repository = await repositoryOver(env.DB);
    expect(
      await repository.findSummary({
        actorId: cw.w.memberS1.id,
        caseId: cw.open.id,
      }),
    ).toBeNull();
    const first = await repository.list({
      actorId: cw.w.admin.id,
      scope: "all",
      status: "active",
      limit: 1,
    });
    expect(first.items.map((i) => i.id)).toEqual([cw.other.id]);
    expect(first.nextCursor).toBeNull();
  });
});
