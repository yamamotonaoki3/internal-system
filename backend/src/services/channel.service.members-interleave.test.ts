// S-05 メンバー一覧（listChannelMembers。決定記録 C-252）：参加の確認（findForViewer）の「後」、人数と行の読み取り
// （readMemberPage）の「前」に、閲覧者が外れる・無効になる順番でも、名簿（人数・名前・状態）を返さないことを確かめる。
// 挟み方は channel-member.active-interleave.test.ts と同じ：本物の Repository（隔離 D1）のすべての関数を Proxy で包み、
// k 回目の呼び出しが返った直後に割り込む。偽の0件ではなく、本物の SQL が閲覧者の今の参加を確かめることを観測する
// （readMemberPage が null を返し、応答は 404 NOT_FOUND）。期待値は設計書 docs/design/channels.md の節
// 「S-05 メンバー一覧（listChannelMembers）」の判定の順 4 から書く。
// データは架空（testuser_285_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupAuthTestData } from "../../test/auth-fixtures";
import {
  TEST_TAG,
  cleanupDepartmentTestData,
  insertChannel,
  insertMember,
} from "../../test/department-fixtures";
import { deactivateUser, fakeAuthorizer } from "../../test/dm-fixtures";
import { insertDepartment, insertUser } from "../../test/role-fixtures";
import { withChannels, type ChannelRepository } from "../db/channel.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { createChannelService } from "./channel.service";

const NOT_FOUND_MESSAGE = "チャンネルが見つかりません";
const OTHER_NAME = "テスト285相手";

let viewerId: string;
let otherIds: string[];
let channel: string;

type Recorder = {
  /** 呼ばれた回数 */
  calls: number;
  /** 割り込みの後に始まった呼び出しの、関数の名前と戻り値 */
  after: { name: string; value: unknown }[];
};

/** 本物の Repository を包み、interruptAfter 回目の呼び出しが返った直後に interrupt を実行する（名前で選ばない） */
function interleave(
  repository: ChannelRepository,
  interruptAfter: number,
  interrupt: () => Promise<void>,
  recorder: Recorder,
): ChannelRepository {
  let interrupted = false;
  return new Proxy(repository, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const startedAfter = interrupted;
        const result: unknown = await (
          value as (...a: unknown[]) => unknown
        ).apply(target, args);
        recorder.calls += 1;
        if (startedAfter)
          recorder.after.push({ name: String(property), value: result });
        if (recorder.calls === interruptAfter && !interrupted) {
          await interrupt();
          interrupted = true;
        }
        return result;
      };
    },
  });
}

async function membersWith(
  interruptAfter: number,
  interrupt: () => Promise<void>,
  recorder: Recorder,
): Promise<unknown> {
  try {
    return await withChannels(env, (repository) =>
      withRoleAssignments(env, (roles) =>
        createChannelService(
          interleave(repository, interruptAfter, interrupt, recorder),
          roles,
          { authorizer: fakeAuthorizer([]) },
        ).members(
          { userId: viewerId, traceId: `unit-auth-285-${crypto.randomUUID()}` },
          channel,
        ),
      ),
    );
  } catch (error) {
    return error;
  }
}

/** 閲覧者以外のメンバーの ID・表示名を含むか */
function leaks(value: unknown): boolean {
  const text = JSON.stringify(value ?? null);
  return otherIds.some((id) => text.includes(id)) || text.includes(OTHER_NAME);
}

const removeViewer = async () => {
  await env.DB.prepare(
    "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
  )
    .bind(channel, viewerId)
    .run();
};
const deactivateViewer = async () => {
  await deactivateUser(viewerId);
};

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const deptId = await insertDepartment("285 割り込み");
  viewerId = await insertUser("testuser_285_interleave_viewer", deptId);
  otherIds = [
    await insertUser("testuser_285_interleave_a", deptId),
    await insertUser("testuser_285_interleave_b", deptId),
  ];
  for (const id of otherIds)
    await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
      .bind(OTHER_NAME, id)
      .run();
  channel = await insertChannel({
    name: `${TEST_TAG}285 割り込みの公開`,
    purpose: "normal",
    departmentId: deptId,
  });
  for (const id of [viewerId, ...otherIds]) await insertMember(channel, id);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAuthTestData();
  await cleanupDepartmentTestData();
});

describe("S-05 メンバー一覧: 参加の確認の後・人数と行を読む前に、閲覧者が外れる・無効になる", () => {
  it.each([
    ["参加の行が消える（退出・外される）", removeViewer],
    ["参加の行を残して無効になる", deactivateViewer],
  ] as const)(
    "S-05 メンバー一覧: %s と、人数と行の読み取りは null を返し、応答は 404 NOT_FOUND で人数・名前・状態を含まない",
    async (_label, interrupt) => {
      // 割り込みなしでは名簿を返す（空振りしないこと）。ほかの有効なメンバーは残っている
      const baseline: Recorder = { calls: 0, after: [] };
      const page = await membersWith(0, interrupt, baseline);
      expect(page).toMatchObject({ memberCount: 3 });
      expect(leaks(page)).toBe(true);
      expect(baseline.calls).toBeGreaterThan(1);
      for (let k = 1; k < baseline.calls; k += 1) {
        const recorder: Recorder = { calls: 0, after: [] };
        const result = await membersWith(k, interrupt, recorder);
        // 応答の本文は code・message と details の展開になる（error-handler）。details に人数などを足していないことまで確かめる
        expect(result, `${k}回目の後`).toBeInstanceOf(AppError);
        const error = result as AppError;
        expect(error.code, `${k}回目の後`).toBe("NOT_FOUND");
        expect(error.status, `${k}回目の後`).toBe(404);
        expect(error.userMessage, `${k}回目の後`).toBe(NOT_FOUND_MESSAGE);
        expect(error.details, `${k}回目の後`).toEqual({});
        expect(leaks(result), `${k}回目の後`).toBe(false);
        const read = recorder.after.find(
          (call) => call.name === "readMemberPage",
        );
        expect(read, `${k}回目の後`).toBeDefined();
        expect(read?.value, `${k}回目の後`).toBeNull();
        for (const call of recorder.after)
          expect(leaks(call.value), `${k}回目の後: ${call.name}`).toBe(false);
      }
    },
  );
});
