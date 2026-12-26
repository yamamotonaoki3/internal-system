// #501 PR-B1 AC-4：アーカイブ・復元・物理削除・後始末と、書き込み中の行（channel_composers）の関係を、マイグレーション済みの一時 D1 で確かめる
// （計画 第2版 第3.3節 B1-A1〜A4、統括の判断の訂正 B1-A1）。
// 期待値の根拠：
//   C-239「状態はアーカイブ時に解消」→ アーカイブの batch で、そのチャンネルの入力中の行を終了にする（行は消さない。番号を残す）
//   計画 第3.2節(6)：取り消された batch では何も変えない（同じ batch の中の1文）
//   統括の判断（指摘4）・ADR-0052 の案：復元の後、保存した番号以下の報告は断り、番号を進めた報告は採用する
//   計画 第3.2節(1)：外部キーの CASCADE で、物理削除と cleanup.sql を変えずに行が消える
//   統括の訂正 B1-A1：アーカイブの後は「入力中の保存行が0件」「人数の SQL は NULL」「権限のある人の API は 409」を分けて確かめる（「0人」と期待しない）
// 実装が前提とする約束：channel-composer.db.test.ts の冒頭と同じ（withChannelComposers・report・count）。
//   GET /api/channels/:channelId/composers（アーカイブ済みは 409）。アーカイブ・復元は既存の withChannels の archive・restore をそのまま使う。
// データは架空（testuser_501ar_、[UNIT_TEST]、outsider_composer_、@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import cleanupSql from "../../db/seeds/cleanup.sql?raw";
import { apiRequest, insertReadyUser } from "../../test/api-request";
import {
  BASE_MS,
  cleanupComposerRows,
  composerRow,
  composerRowsOf,
  countInput,
  foreignKeyViolations,
  insertComposerRow,
  newTabId,
  reportInput,
  type ComposerState,
} from "../../test/channel-composer-fixtures";
import {
  archiveEvents,
  channelVersion,
  insertManagedChannel,
  manageTraceId,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
} from "../../test/channel-purge-fixtures";
import {
  insertChannel,
  insertDepartmentWithChannels,
  insertMember,
  makeGlobalAdmin,
  makeOwner,
  type SeededDepartment,
} from "../../test/department-fixtures";
import { insertUser, testId } from "../../test/role-fixtures";
import { withChannelComposers } from "./channel-composer.repository";
import { withChannelPurges } from "./channel-purge.repository";
import { ChannelManageConflictError, withChannels } from "./channel.repository";

const T = BASE_MS;

let deptA: SeededDepartment;
let owner: { userId: string; token: string };
let admin: string;
let x: string;
let y: string;
/** アーカイブする部署 A の通常のチャンネル（参加：owner・x・y） */
let room: string;
/** アーカイブしない部署 A の通常のチャンネル（参加：x） */
let other: string;
const purgeRooms = new Set<string>();

const sorted = (ids: string[]) => [...ids].sort();

function report(input: {
  channelId?: string;
  userId: string;
  tabId: string;
  seq: number;
  state?: ComposerState;
  nowMs: number;
}): Promise<number> {
  return withChannelComposers(env, (r) =>
    r.report(reportInput({ channelId: room, ...input })),
  );
}

function count(
  actorId: string,
  nowMs: number,
  channelId: string = room,
): Promise<number | null> {
  return withChannelComposers(env, (r) =>
    r.count(countInput(channelId, actorId, nowMs)),
  );
}

async function archive(options: { recipientIds?: string[]; version?: number }) {
  const version = options.version ?? (await channelVersion(room));
  return withChannels(env, (r) =>
    r.archive({
      roomId: room,
      actorId: owner.userId,
      version,
      reason: null,
      eventId: testId("ARCV"),
      recipientIds: options.recipientIds ?? sorted([x, y]),
      traceId: manageTraceId(),
    }),
  );
}

async function restore() {
  const version = await channelVersion(room);
  const [event] = await archiveEvents(room);
  if (event === undefined) throw new Error("アーカイブの記録がありません");
  return withChannels(env, (r) =>
    r.restore({
      roomId: room,
      actorId: owner.userId,
      version,
      eventId: event.id,
      recipientIds: sorted([x, y]),
      traceId: manageTraceId(),
    }),
  );
}

/** 入力中の行の数（終了の行は数えない） */
async function composingRowsOf(channelId: string) {
  return (await composerRowsOf(channelId)).filter(
    (row) => row.state === "composing",
  );
}

beforeEach(async () => {
  deptA = await insertDepartmentWithChannels("501書き込みAR_A");
  owner = await insertReadyUser("testuser_501ar_owner", deptA.id);
  admin = await insertUser("testuser_501ar_admin", deptA.id);
  x = await insertUser("testuser_501ar_x", deptA.id);
  y = await insertUser("testuser_501ar_y", deptA.id);
  await makeOwner(owner.userId, deptA.id);
  await makeGlobalAdmin(admin);
  room = await insertManagedChannel("501書き込みAR", {
    departmentId: deptA.id,
    members: [owner.userId, x, y],
  });
  other = await insertManagedChannel("501書き込みAR別", {
    departmentId: deptA.id,
    members: [x],
  });
});

afterEach(async () => {
  await env.DB.exec("DROP TRIGGER IF EXISTS unit_fail_501_channel_archive");
  try {
    expect(await cleanupComposerRows()).toBe(0);
  } finally {
    await cleanupPurgeScenario(purgeRooms);
    purgeRooms.clear();
  }
});

describe("#501 AC-4 アーカイブで入力中を終わらせる（B1-A1・A2）", () => {
  it("#501 AC-4（B1-A1・C-239）: アーカイブの batch で、そのチャンネルの入力中の保存行は0件（番号を残して終了）、人数の SQL は NULL、管理者の API は 409。ほかのチャンネルは入力中のまま", async () => {
    const tab = newTabId();
    const otherTab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 3, nowMs: T })).toBe(1);
    expect(
      await report({
        channelId: other,
        userId: x,
        tabId: otherTab,
        seq: 1,
        nowMs: T,
      }),
    ).toBe(1);
    expect(await archive({})).not.toBeNull();

    // ① 保存行：入力中は0件。行は消さず、番号を残して終了にする
    expect(await composingRowsOf(room)).toEqual([]);
    expect(await composerRow(room, x, tab)).toMatchObject({
      seq: 3,
      state: "ended",
    });
    // ② 人数の SQL：アーカイブ済みは管理の対象でないので NULL（0 ではない）
    expect(await count(owner.userId, T + 1)).toBeNull();
    // ③ 権限のある人の API：アーカイブ済みは 409
    const response = await apiRequest(
      "GET",
      `/api/channels/${room}/composers`,
      { token: owner.token },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "CONFLICT" });
    // ほかのチャンネルは変わらない
    expect(await composerRow(other, x, otherTab)).toMatchObject({
      seq: 1,
      state: "composing",
    });
    expect(await count(owner.userId, T + 1, other)).toBe(1);
  });

  it.each([
    [
      "版の不一致",
      async () => {
        const version = await channelVersion(room);
        return archive({ version: version + 5 });
      },
    ],
    ["宛先の変更", () => archive({ recipientIds: [x] })],
    [
      "最後の UPDATE の失敗",
      async () => {
        await env.DB.exec(
          "CREATE TRIGGER unit_fail_501_channel_archive BEFORE UPDATE OF deleted_at ON channels WHEN NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'unit test failure'); END",
        );
        return archive({});
      },
    ],
  ] as const)(
    "#501 AC-4（B1-A1）: %s で取り消されたアーカイブの batch では、入力中のまま（1人）",
    async (label, run) => {
      const tab = newTabId();
      expect(await report({ userId: x, tabId: tab, seq: 1, nowMs: T })).toBe(1);
      const error = await run().then(
        () => null,
        (e: unknown) => e,
      );
      if (label === "最後の UPDATE の失敗") expect(error).toBeInstanceOf(Error);
      else expect(error).toBeInstanceOf(ChannelManageConflictError);
      expect(await composerRow(room, x, tab)).toMatchObject({
        seq: 1,
        state: "composing",
      });
      expect(await count(owner.userId, T + 1)).toBe(1);
    },
  );

  it("#501 AC-4（B1-A2）: 報告 → アーカイブの順では終了になり、アーカイブ → 報告の順では0行（新しい行も、番号を進めた更新もない）", async () => {
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 1, nowMs: T })).toBe(1);
    expect(await archive({})).not.toBeNull();
    expect(await composerRow(room, x, tab)).toMatchObject({ state: "ended" });

    const yTab = newTabId();
    expect(await report({ userId: y, tabId: yTab, seq: 1, nowMs: T + 1 })).toBe(
      0,
    );
    expect(await composerRow(room, y, yTab)).toBeNull();
    expect(await report({ userId: x, tabId: tab, seq: 2, nowMs: T + 1 })).toBe(
      0,
    );
    expect(await composerRow(room, x, tab)).toMatchObject({
      seq: 1,
      state: "ended",
    });
    expect(await composingRowsOf(room)).toEqual([]);
  });
});

describe("#501 AC-4 復元の後の古い報告（B1-A3）", () => {
  it("#501 AC-4（B1-A3・指摘4）: アーカイブ → 復元 → 保存した番号以下の報告は0行で0人。番号を進めた報告は採用されて1人", async () => {
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 3, nowMs: T })).toBe(1);
    expect(await archive({})).not.toBeNull();
    expect(await restore()).not.toBeNull();

    expect(await report({ userId: x, tabId: tab, seq: 2, nowMs: T + 1 })).toBe(
      0,
    );
    expect(await report({ userId: x, tabId: tab, seq: 3, nowMs: T + 1 })).toBe(
      0,
    );
    expect(await count(owner.userId, T + 1)).toBe(0);

    expect(await report({ userId: x, tabId: tab, seq: 4, nowMs: T + 2 })).toBe(
      1,
    );
    expect(await composerRow(room, x, tab)).toMatchObject({
      seq: 4,
      state: "composing",
      reported_at_ms: T + 2,
    });
    expect(await count(owner.userId, T + 2)).toBe(1);
  });
});

/** cleanup.sql をコメント行を除いて文ごとに分ける（cleanup-sql.*.db.test.ts と同じ分け方） */
function statementsOf(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.trim().replace(/;$/, ""))
    .filter((statement) => statement.length > 0);
}

describe("#501 AC-4 外部キーの CASCADE（B1-A4）", () => {
  it("#501 AC-4（B1-A4）: 物理削除の確定（purgeFinalStatements）の後、そのチャンネルの書き込み中の行は0件。ほかのチャンネルの行は残り、外部キーの違反がない", async () => {
    const otherTab = newTabId();
    await insertComposerRow({
      channel_id: other,
      user_id: x,
      tab_id: otherTab,
      seq: 1,
      state: "composing",
      reported_at_ms: T,
    });
    purgeRooms.add(room);
    await markArchived(room, admin);
    // 物理削除の直前（アーカイブ済み・削除中）に、終了と入力中の行を用意する
    await insertComposerRow({
      channel_id: room,
      user_id: x,
      tab_id: newTabId(),
      seq: 2,
      state: "ended",
      reported_at_ms: T,
    });
    await insertComposerRow({
      channel_id: room,
      user_id: y,
      tab_id: newTabId(),
      seq: 1,
      state: "composing",
      reported_at_ms: T,
    });
    await markPurging(room, admin);
    const finalized = await withChannelPurges(env, async (repository) => {
      const token = await repository.acquireLease(room, 60_000);
      if (token === null) throw new Error("削除の貸し出しを取れませんでした");
      return repository.finalize(room, token);
    });
    expect(finalized).toBe(true);
    expect(await composerRowsOf(room)).toEqual([]);
    expect(await composerRow(other, x, otherTab)).not.toBeNull();
    expect(await foreignKeyViolations()).toEqual([]);
  });

  describe("cleanup.sql（2つの経路を別々に確かめる）", () => {
    const OUTSIDER_DEPT = testId("501OUTDEPT");
    const OUTSIDER_ROOM = testId("501OUTROOM");
    const OUTSIDER_USER = testId("501OUTUSER");

    beforeEach(async () => {
      // テストの識別子（[UNIT_TEST]・testuser_）に当たらない部署・利用者・チャンネル（cleanup.sql が消してはいけないもの）
      await env.DB.prepare(
        "INSERT INTO departments (id, name, name_normalized, is_active, created_at) VALUES (?, ?, ?, 1, ?)",
      )
        .bind(
          OUTSIDER_DEPT,
          "対象外の部署501",
          "対象外の部署501",
          "2026-11-09T00:00:00.000Z",
        )
        .run();
      await insertUser("outsider_composer_001", OUTSIDER_DEPT, {
        id: OUTSIDER_USER,
      });
      await insertChannel({
        name: "対象外のチャンネル501",
        purpose: "normal",
        departmentId: OUTSIDER_DEPT,
        id: OUTSIDER_ROOM,
      });
      await insertMember(OUTSIDER_ROOM, x);
      await insertMember(OUTSIDER_ROOM, OUTSIDER_USER);
    });

    afterEach(async () => {
      // 対象外のデータを、外部キーの順に自分で消す（cleanup.sql が残すべきものを残した後の後始末）。表がまだない（Red）ときも残りは必ず行う
      try {
        await env.DB.prepare(
          "DELETE FROM channel_composers WHERE channel_id = ?1 OR user_id = ?2",
        )
          .bind(OUTSIDER_ROOM, OUTSIDER_USER)
          .run();
      } finally {
        await env.DB.batch([
          env.DB.prepare(
            "DELETE FROM channel_members WHERE channel_id = ?",
          ).bind(OUTSIDER_ROOM),
          env.DB.prepare("DELETE FROM channels WHERE room_id = ?").bind(
            OUTSIDER_ROOM,
          ),
          env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(OUTSIDER_ROOM),
          env.DB.prepare("DELETE FROM users WHERE id = ?").bind(OUTSIDER_USER),
          env.DB.prepare("DELETE FROM departments WHERE id = ?").bind(
            OUTSIDER_DEPT,
          ),
        ]);
      }
    });

    it("#501 AC-4（B1-A4）: 試験の部署のチャンネルの行はチャンネルの削除で、残すチャンネル上の試験の利用者の行は利用者の削除で消え、無関係の行は残る。外部キーの違反がない", async () => {
      const viaChannel = {
        channel_id: room,
        user_id: x,
        tab_id: newTabId(),
        seq: 1,
        state: "composing" as const,
        reported_at_ms: T,
      };
      const viaUser = {
        channel_id: OUTSIDER_ROOM,
        user_id: x,
        tab_id: newTabId(),
        seq: 1,
        state: "composing" as const,
        reported_at_ms: T,
      };
      const unrelated = {
        channel_id: OUTSIDER_ROOM,
        user_id: OUTSIDER_USER,
        tab_id: newTabId(),
        seq: 1,
        state: "composing" as const,
        reported_at_ms: T,
      };
      for (const row of [viaChannel, viaUser, unrelated])
        await insertComposerRow(row);

      const exists = async (row: typeof viaChannel) =>
        (await composerRow(row.channel_id, row.user_id, row.tab_id)) !== null;
      // 1文ずつ流し、どの文の後で行が消えたかを記録する（外部キーの違反があれば、その文で失敗する）
      const removedBy = new Map<string, string>();
      for (const statement of statementsOf(cleanupSql)) {
        await env.DB.prepare(statement).all();
        for (const [name, row] of [
          ["viaChannel", viaChannel],
          ["viaUser", viaUser],
        ] as const)
          if (!removedBy.has(name) && !(await exists(row)))
            removedBy.set(name, statement);
      }
      expect(removedBy.get("viaChannel")).toMatch(/^DELETE FROM channels\b/);
      expect(removedBy.get("viaUser")).toMatch(/^DELETE FROM users\b/);
      expect(await exists(unrelated)).toBe(true);
      expect(await foreignKeyViolations()).toEqual([]);
    });
  });
});
