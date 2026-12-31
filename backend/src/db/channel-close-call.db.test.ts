// #501 PR-B2 AC-3・AC-4：アーカイブ前の呼びかけ（待機の行 channel_close_calls・一覧の印・監査・アーカイブでの停止）を、
// マイグレーション済みの一時 D1 で確かめる（計画 第4版 第4.1節 C-D1〜C-D17、統括の判断「B2の計画の第4版の確認への判断」の補足）。
// 境界（30秒・10分）と印の真偽は、この DB の層で確かめる（Service・ルートで重ねない）。時刻は試験が決めて Repository・一覧に渡す。
// 工程の合格の分け方（計画 第10節・3回目の軽微2）：試験名に「（U5 印）」とあるものは印の有無を見る（U5 から合格を求める）。
//   ほかは保存行・監査・Repository の戻り値だけを見る（U3・U4 で合格を求める）。印の判定を試験の側に書いて代わりにしない。
// 期待値の根拠：
//   本人の決定（項目226）1 呼びかけは「待つ」から確定かキャンセルまで、2 操作者本人は人数に入れず呼びかけも出さない
//   C-239（アーカイブ時に解消）・C-249・課題 #501 AC-3（呼びかけの表示）・AC-4（誰が・何をは見せない）
//   計画 第4版 2.1〜2.6・2.8・2.9（開始は掃除 → 監査 → 書き込み、停止は監査 → 書き込み → 掃除。期限は大きい方を残す。停止は停止の時刻から10分残す。
//     印は呼びかけた人の今の資格を確かめ、見ている人が今も管理できる人として待っている間は隠す。アーカイブで停止にする。監査は開始と明示の停止だけ）
//   統括の判断の補足：C-D12 に10分を過ぎた同じ回の再送と掃除の後に行がない例、C-D8 に別の人・別の部屋の同じ waitId だけが停止済みの例
// 実装が前提とする約束（実装前。名前は計画 2.5・2.7・2.8。報告に一覧を書いた）：
//   repository.startCloseCall({ channelId, actorId, waitId, traceId, expiresAtMs, staleBeforeMs }): Promise<boolean>（書き込みの文が行を返したか）
//   repository.stopCloseCall({ channelId, actorId, waitId, traceId, nowMs, staleBeforeMs }): Promise<boolean>
//   repository.isCloseCallStopped({ channelId, actorId, waitId }): Promise<boolean>（対象の回の行があり stopped = 1 か）
//   message.repository の listLatest・listAfter・listRepliesLatest・listRepliesAfter の末尾に任意の nowMs。readState.closeCall（真偽）
//   channelManagerSql(actorId: string | SQL)・composerManagerSql(channelId: string | SQL, actorId: string | SQL)
// データは架空（testuser_501cc_、[UNIT_TEST]、outsider_closecall_、@example.com）。
import { env } from "cloudflare:workers";
import { sql, type SQL } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cleanupSql from "../../db/seeds/cleanup.sql?raw";
import {
  BASE_MS,
  CLOSE_CALL_ACTION,
  RETENTION_MS,
  cleanupCloseCallRows,
  closeCallAudits,
  closeCallRow,
  closeCallRowsOf,
  closeCallTraceId,
  foreignKeyViolations,
  insertCloseCallRow,
  newWaitId,
  removeOwner,
  startCloseCallInput,
  stopCloseCallInput,
  type CloseCallRow,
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
import { deactivateUser } from "../../test/dm-fixtures";
import { deactivateDepartment } from "../../test/message-modify-fixtures";
import { insertUser, testId } from "../../test/role-fixtures";
import { ZERO, seedParent } from "../../test/thread-fixtures";
import {
  createChannelComposerRepository,
  withChannelComposers,
} from "./channel-composer.repository";
import { composerManagerSql } from "./channel-composer.sql";
import { channelManagerSql } from "./channel-manage.sql";
import { withChannelPurges } from "./channel-purge.repository";
import { ChannelManageConflictError, withChannels } from "./channel.repository";
import { withDatabase } from "./database";
import { createMessageRepository, withMessages } from "./message.repository";

const T = BASE_MS;
/** 印の期限（開始・延長から30秒）。本番の定数から作らない */
const TTL = 30_000;

let deptA: SeededDepartment;
let deptB: SeededDepartment;
/** 全体管理者（room・other の参加者） */
let admin: string;
/** 部署 A のオーナー（room・other の参加者） */
let ownerA: string;
/** 部署 B のオーナー（どこにも参加しない） */
let ownerB: string;
/** 部署 A の一般社員（room・other の参加者。書き込める参加者＝印を見る人） */
let x: string;
let y: string;
/** 部署 A の一般社員（未参加の読み手） */
let z: string;
/** 部署 A の公開の通常のチャンネル（参加：ownerA・admin・x・y） */
let room: string;
/** 部署 A の別の通常のチャンネル（参加：ownerA・admin・x・y。相関の条件が崩れたときに当たる行） */
let other: string;
const purgeRooms = new Set<string>();
let parentNo = 0;

type Call = {
  channelId?: string;
  actorId: string;
  waitId: string;
  nowMs: number;
  traceId?: string;
};

function start(input: Call): Promise<boolean> {
  return withChannelComposers(env, (r) =>
    r.startCloseCall(startCloseCallInput({ channelId: room, ...input })),
  );
}

function stop(input: Call): Promise<boolean> {
  return withChannelComposers(env, (r) =>
    r.stopCloseCall(stopCloseCallInput({ channelId: room, ...input })),
  );
}

function isStopped(
  actorId: string,
  waitId: string,
  channelId: string = room,
): Promise<boolean> {
  return withChannelComposers(env, (r) =>
    r.isCloseCallStopped({ channelId, actorId, waitId }),
  );
}

/** 一覧（最新）の readState.closeCall。読めない人は null */
async function flag(
  viewerId: string,
  nowMs: number,
  channelId: string = room,
): Promise<boolean | null> {
  const page = await withMessages(env, (r) =>
    r.listLatest(channelId, 1, undefined, viewerId, nowMs),
  );
  return page.readState === null ? null : page.readState.closeCall;
}

/** 印が出ているか（読めない人も「出ていない」として扱う。C-D9 の見る人の資格で使う） */
async function shown(
  viewerId: string,
  nowMs: number,
  channelId: string = room,
): Promise<boolean> {
  return (await flag(viewerId, nowMs, channelId)) === true;
}

const startAudits = async (channelId: string = room) =>
  (await closeCallAudits(channelId)).filter(
    (a) => a.detail === '{"active":true}',
  );
const stopAudits = async (channelId: string = room) =>
  (await closeCallAudits(channelId)).filter(
    (a) => a.detail === '{"active":false}',
  );

const row = (overrides: Partial<CloseCallRow> & { wait_id: string }) => ({
  channel_id: room,
  called_by: ownerA,
  expires_at_ms: T + TTL,
  stopped: 0,
  ...overrides,
});

beforeEach(async () => {
  deptA = await insertDepartmentWithChannels("501呼びかけDB_A");
  deptB = await insertDepartmentWithChannels("501呼びかけDB_B");
  admin = await insertUser("testuser_501cc_admin", deptA.id);
  ownerA = await insertUser("testuser_501cc_ownera", deptA.id);
  ownerB = await insertUser("testuser_501cc_ownerb", deptB.id);
  x = await insertUser("testuser_501cc_x", deptA.id);
  y = await insertUser("testuser_501cc_y", deptA.id);
  z = await insertUser("testuser_501cc_z", deptA.id);
  await makeGlobalAdmin(admin);
  await makeOwner(ownerA, deptA.id);
  await makeOwner(ownerB, deptB.id);
  room = await insertManagedChannel("501呼びかけ", {
    departmentId: deptA.id,
    members: [ownerA, admin, x, y],
  });
  other = await insertManagedChannel("501呼びかけ別", {
    departmentId: deptA.id,
    members: [ownerA, admin, x, y],
  });
});

afterEach(async () => {
  vi.useRealTimers();
  await env.DB.exec("DROP TRIGGER IF EXISTS unit_fail_501_close_call_archive");
  try {
    expect(await cleanupCloseCallRows()).toEqual({ rows: 0, audits: 0 });
  } finally {
    await cleanupPurgeScenario(purgeRooms);
    purgeRooms.clear();
  }
});

describe("#501 AC-4 待機の表（C-D1）", () => {
  const TABLE = "channel_close_calls";

  it("#501 AC-4（C-D1）: 表があり、列は5つ（型・NOT NULL・主キーの順・stopped の既定値 0 が計画どおり）", async () => {
    expect(
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
        .bind(TABLE)
        .first<{ name: string }>(),
    ).toEqual({ name: TABLE });
    const { results } = await env.DB.prepare(
      `SELECT name, type, "notnull" AS not_null, dflt_value, pk FROM pragma_table_info('${TABLE}') ORDER BY cid`,
    ).all<{
      name: string;
      type: string;
      not_null: number;
      dflt_value: string | null;
      pk: number;
    }>();
    expect(results.map((c) => ({ ...c, type: c.type.toUpperCase() }))).toEqual([
      {
        name: "channel_id",
        type: "TEXT",
        not_null: 1,
        dflt_value: null,
        pk: 1,
      },
      {
        name: "called_by",
        type: "TEXT",
        not_null: 1,
        dflt_value: null,
        pk: 2,
      },
      { name: "wait_id", type: "TEXT", not_null: 1, dflt_value: null, pk: 3 },
      {
        name: "expires_at_ms",
        type: "INTEGER",
        not_null: 1,
        dflt_value: null,
        pk: 0,
      },
      {
        name: "stopped",
        type: "INTEGER",
        not_null: 1,
        dflt_value: "0",
        pk: 0,
      },
    ]);
  });

  it("#501 AC-4（C-D1）: 外部キーは channels.room_id と users.id で、どちらも ON DELETE CASCADE", async () => {
    const { results } = await env.DB.prepare(
      `SELECT "table" AS target, "from" AS source, "to" AS column_name, on_delete FROM pragma_foreign_key_list('${TABLE}') ORDER BY "from"`,
    ).all();
    expect(results).toEqual([
      {
        target: "users",
        source: "called_by",
        column_name: "id",
        on_delete: "CASCADE",
      },
      {
        target: "channels",
        source: "channel_id",
        column_name: "room_id",
        on_delete: "CASCADE",
      },
    ]);
  });

  it("#501 AC-4（C-D1）: 索引は主キーの自動の索引だけ（足さない）。定義に stopped の CHECK がある", async () => {
    const { results } = await env.DB.prepare(
      `SELECT name, origin FROM pragma_index_list('${TABLE}') ORDER BY name`,
    ).all();
    expect(results).toEqual([
      { name: `sqlite_autoindex_${TABLE}_1`, origin: "pk" },
    ]);
    const definition = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
      .bind(TABLE)
      .first<{ sql: string }>();
    expect(definition?.sql).toMatch(
      /CHECK\s*\(.*stopped.*in\s*\(\s*0\s*,\s*1\s*\)/is,
    );
  });

  it("#501 AC-4（C-D1）: stopped を省いた行は 0。stopped が 2・NULL、存在しないチャンネル・利用者、主キーの重複の挿入は失敗し、行は増えない", async () => {
    const waitId = newWaitId();
    await env.DB.prepare(
      `INSERT INTO ${TABLE} (channel_id, called_by, wait_id, expires_at_ms) VALUES (?, ?, ?, ?)`,
    )
      .bind(room, ownerA, waitId, T)
      .run();
    expect(await closeCallRow(room, ownerA, waitId)).toMatchObject({
      stopped: 0,
    });
    const failures: [unknown[], RegExp][] = [
      [[room, ownerA, newWaitId(), T, 2], /CHECK constraint failed/i],
      [[room, ownerA, newWaitId(), T, null], /NOT NULL/i],
      [[room, ownerA, newWaitId(), null, 0], /NOT NULL/i],
      [[testId("501CCNONE"), ownerA, newWaitId(), T, 0], /FOREIGN KEY/i],
      [[room, testId("501CCNOUSER"), newWaitId(), T, 0], /FOREIGN KEY/i],
      [
        [room, ownerA, waitId, T + 1, 1],
        /UNIQUE constraint failed|PRIMARY KEY/i,
      ],
    ];
    for (const [values, pattern] of failures) {
      const error = await env.DB.prepare(
        `INSERT INTO ${TABLE} (channel_id, called_by, wait_id, expires_at_ms, stopped) VALUES (?, ?, ?, ?, ?)`,
      )
        .bind(...values)
        .run()
        .then(
          () => null,
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        );
      expect(error).toMatch(pattern);
    }
    expect(await closeCallRowsOf(room)).toHaveLength(1);
  });
});

describe("#501 AC-3 30秒の期限と延長（C-D2）", () => {
  it("#501 AC-3（C-D2）: 開始 T は期限 T+30,000 の停止していない行で、開始の監査が1件。T+20,000 の延長で期限 T+50,000、監査は増えない", async () => {
    const waitId = newWaitId();
    expect(await start({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await closeCallRow(room, ownerA, waitId)).toEqual({
      channel_id: room,
      called_by: ownerA,
      wait_id: waitId,
      expires_at_ms: T + 30_000,
      stopped: 0,
    });
    expect(await startAudits()).toHaveLength(1);
    expect(await start({ actorId: ownerA, waitId, nowMs: T + 20_000 })).toBe(
      true,
    );
    expect(await closeCallRow(room, ownerA, waitId)).toMatchObject({
      expires_at_ms: T + 50_000,
      stopped: 0,
    });
    expect(await closeCallAudits(room)).toHaveLength(1);
  });

  it("#501 AC-3（C-D2・U5 印）: 開始 T は T+29,999 で印あり・T+30,000 でなし。T+20,000 の延長で T+49,999 まであり・T+50,000 でなし", async () => {
    const waitId = newWaitId();
    expect(await start({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await flag(x, T + 29_999)).toBe(true);
    expect(await flag(x, T + 30_000)).toBe(false);
    expect(await start({ actorId: ownerA, waitId, nowMs: T + 20_000 })).toBe(
      true,
    );
    expect(await flag(x, T + 49_999)).toBe(true);
    expect(await flag(x, T + 50_000)).toBe(false);
  });

  it("#501 AC-3（C-D2）: 期限が切れても停止していない回は、10分以内の延長で戻る（行を作り直さず、開始の監査は増えない）", async () => {
    const waitId = newWaitId();
    expect(await start({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await start({ actorId: ownerA, waitId, nowMs: T + 130_000 })).toBe(
      true,
    );
    expect(await closeCallRow(room, ownerA, waitId)).toMatchObject({
      expires_at_ms: T + 160_000,
      stopped: 0,
    });
    expect(await startAudits()).toHaveLength(1);
  });

  it("#501 AC-3（C-D2・U5 印）: 期限が切れた後の10分以内の延長で、印がまた出る", async () => {
    const waitId = newWaitId();
    expect(await start({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await flag(x, T + 130_000)).toBe(false);
    expect(await start({ actorId: ownerA, waitId, nowMs: T + 130_000 })).toBe(
      true,
    );
    expect(await flag(x, T + 130_000)).toBe(true);
    expect(await flag(x, T + 159_999)).toBe(true);
    expect(await flag(x, T + 160_000)).toBe(false);
  });

  it("#501 AC-3（C-D2・3回目の重大1）: 時刻 0 に開始、時刻 20,000 の延長（期限 50,000）を先に書き、時刻 10,000 で作った延長（期限 40,000）を後で書く → どちらも行を返し、期限は 50,000 のまま。等しい期限の再送も行を返し期限は変わらない。開始の監査は合計1件", async () => {
    const waitId = newWaitId();
    expect(await start({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await start({ actorId: ownerA, waitId, nowMs: T + 20_000 })).toBe(
      true,
    );
    expect(await start({ actorId: ownerA, waitId, nowMs: T + 10_000 })).toBe(
      true,
    );
    expect(await closeCallRow(room, ownerA, waitId)).toMatchObject({
      expires_at_ms: T + 50_000,
      stopped: 0,
    });
    expect(await start({ actorId: ownerA, waitId, nowMs: T + 20_000 })).toBe(
      true,
    );
    expect(await closeCallRow(room, ownerA, waitId)).toMatchObject({
      expires_at_ms: T + 50_000,
      stopped: 0,
    });
    expect(await closeCallAudits(room)).toEqual([
      expect.objectContaining({ detail: '{"active":true}' }),
    ]);
  });

  it("#501 AC-3（C-D2・3回目の重大1・U5 印）: 上の順で書いた後、49,999 で印あり・50,000 でなし", async () => {
    const waitId = newWaitId();
    await start({ actorId: ownerA, waitId, nowMs: T });
    await start({ actorId: ownerA, waitId, nowMs: T + 20_000 });
    await start({ actorId: ownerA, waitId, nowMs: T + 10_000 });
    expect(await flag(x, T + 49_999)).toBe(true);
    expect(await flag(x, T + 50_000)).toBe(false);
  });
});

describe("#501 AC-3 停止が先に届いた回（C-D3）", () => {
  it("#501 AC-3（C-D3）: 未知の waitId の停止で停止済みの行（期限の列 = 停止の時刻）ができ、後から届いた同じ回の開始・延長は行を返さず、行も監査も変わらない。別の waitId は通常どおり", async () => {
    const waitId = newWaitId();
    expect(await stop({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    const stopped = {
      channel_id: room,
      called_by: ownerA,
      wait_id: waitId,
      expires_at_ms: T,
      stopped: 1,
    };
    expect(await closeCallRow(room, ownerA, waitId)).toEqual(stopped);
    expect(await closeCallAudits(room)).toEqual([]);
    for (const nowMs of [T + 1_000, T + 5_000])
      expect(await start({ actorId: ownerA, waitId, nowMs })).toBe(false);
    expect(await closeCallRow(room, ownerA, waitId)).toEqual(stopped);
    expect(await closeCallAudits(room)).toEqual([]);

    const again = newWaitId();
    expect(
      await start({ actorId: ownerA, waitId: again, nowMs: T + 5_000 }),
    ).toBe(true);
    expect(await closeCallRow(room, ownerA, again)).toMatchObject({
      expires_at_ms: T + 35_000,
      stopped: 0,
    });
    expect(await startAudits()).toHaveLength(1);
  });

  it("#501 AC-3（C-D3・U5 印）: 停止が先に届いた回の開始では印が出ず、待ち直し（別の waitId）では出る", async () => {
    const waitId = newWaitId();
    await stop({ actorId: ownerA, waitId, nowMs: T });
    await start({ actorId: ownerA, waitId, nowMs: T + 1_000 });
    expect(await flag(x, T + 1_000)).toBe(false);
    await start({ actorId: ownerA, waitId: newWaitId(), nowMs: T + 2_000 });
    expect(await flag(x, T + 2_000)).toBe(true);
  });
});

describe("#501 AC-3 停止から10分・期限から10分（C-D4・2回目の重大1）", () => {
  it("#501 AC-3（C-D4(a)）: 停止していない回が期限 E で切れ、E+599,999 の延長は同じ行を延ばす（監査は増えない）", async () => {
    const waitId = newWaitId();
    const E = T + 30_000;
    await start({ actorId: ownerA, waitId, nowMs: T });
    expect(await start({ actorId: ownerA, waitId, nowMs: E + 599_999 })).toBe(
      true,
    );
    expect(await closeCallRow(room, ownerA, waitId)).toMatchObject({
      expires_at_ms: E + 599_999 + 30_000,
      stopped: 0,
    });
    expect(await startAudits()).toHaveLength(1);
  });

  it("#501 AC-3（C-D4(a)）: E+600,000 に同じ回の延長が届くと、掃除で消えて作り直され、開始の監査が1件増える", async () => {
    const waitId = newWaitId();
    const E = T + 30_000;
    await start({ actorId: ownerA, waitId, nowMs: T });
    expect(await start({ actorId: ownerA, waitId, nowMs: E + 600_000 })).toBe(
      true,
    );
    expect(await closeCallRow(room, ownerA, waitId)).toEqual({
      channel_id: room,
      called_by: ownerA,
      wait_id: waitId,
      expires_at_ms: E + 600_000 + 30_000,
      stopped: 0,
    });
    expect(await startAudits()).toHaveLength(2);
  });

  it("#501 AC-3（C-D4(b)）: 開始0・期限30,000 の回を 629,999 に停止 → 期限の列は 629,999。630,000 と 1,229,998 の同じ回の延長は断り、行は停止のまま・開始の監査は1件のまま。1,229,999 のほかの回の開始で、この行は掃除で消える", async () => {
    const waitId = newWaitId();
    expect(await start({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await stop({ actorId: ownerA, waitId, nowMs: T + 629_999 })).toBe(
      true,
    );
    const stopped = {
      channel_id: room,
      called_by: ownerA,
      wait_id: waitId,
      expires_at_ms: T + 629_999,
      stopped: 1,
    };
    expect(await closeCallRow(room, ownerA, waitId)).toEqual(stopped);
    for (const nowMs of [T + 630_000, T + 1_229_998]) {
      expect(await start({ actorId: ownerA, waitId, nowMs })).toBe(false);
      expect(await closeCallRow(room, ownerA, waitId)).toEqual(stopped);
    }
    expect(await startAudits()).toHaveLength(1);
    expect(await stopAudits()).toHaveLength(1);

    const next = newWaitId();
    expect(
      await start({ actorId: admin, waitId: next, nowMs: T + 1_229_999 }),
    ).toBe(true);
    expect(await closeCallRow(room, ownerA, waitId)).toBeNull();
    expect(await closeCallRow(room, admin, next)).not.toBeNull();
  });

  it("#501 AC-3（C-D4(b)・U5 印）: 停止の後に届いた同じ回の延長では、印が出ない", async () => {
    const waitId = newWaitId();
    await start({ actorId: ownerA, waitId, nowMs: T });
    await stop({ actorId: ownerA, waitId, nowMs: T + 629_999 });
    for (const nowMs of [T + 630_000, T + 1_229_998]) {
      await start({ actorId: ownerA, waitId, nowMs });
      expect(await flag(x, nowMs)).toBe(false);
    }
  });
});

describe("#501 AC-3 同じ管理者の2画面（C-D5）", () => {
  it("#501 AC-3（C-D5）: 回 A を止めても回 B の行は停止していないまま。ほかの管理者の待機の行も変わらない", async () => {
    const a = newWaitId();
    const b = newWaitId();
    const others = newWaitId();
    await start({ actorId: ownerA, waitId: a, nowMs: T });
    await start({ actorId: ownerA, waitId: b, nowMs: T });
    await start({ actorId: admin, waitId: others, nowMs: T });
    const before = await closeCallRow(room, admin, others);
    expect(await stop({ actorId: ownerA, waitId: a, nowMs: T + 1_000 })).toBe(
      true,
    );
    expect(await closeCallRow(room, ownerA, a)).toMatchObject({ stopped: 1 });
    expect(await closeCallRow(room, ownerA, b)).toMatchObject({
      expires_at_ms: T + 30_000,
      stopped: 0,
    });
    expect(await closeCallRow(room, admin, others)).toEqual(before);
  });

  it("#501 AC-3（C-D5・U5 印）: 回 A を止めても、回 B の印は参加者に出たまま", async () => {
    const a = newWaitId();
    const b = newWaitId();
    await start({ actorId: ownerA, waitId: a, nowMs: T });
    await start({ actorId: ownerA, waitId: b, nowMs: T });
    await stop({ actorId: ownerA, waitId: a, nowMs: T + 1_000 });
    expect(await flag(x, T + 1_000)).toBe(true);
    await stop({ actorId: ownerA, waitId: b, nowMs: T + 2_000 });
    expect(await flag(x, T + 2_000)).toBe(false);
  });
});

describe("#501 AC-3 決定2：待っている管理者には出さない（C-D6）", () => {
  it("#501 AC-3（C-D6・決定2・U5 印）: 管理者 A・B が両方待つ間は A・B に出ず、第三の参加者 C には出る。A だけ止めると A には出て、B には出ない", async () => {
    const a = newWaitId();
    const b = newWaitId();
    await start({ actorId: ownerA, waitId: a, nowMs: T });
    await start({ actorId: admin, waitId: b, nowMs: T });
    expect(await flag(ownerA, T + 1)).toBe(false);
    expect(await flag(admin, T + 1)).toBe(false);
    expect(await flag(x, T + 1)).toBe(true);
    await stop({ actorId: ownerA, waitId: a, nowMs: T + 2 });
    expect(await flag(ownerA, T + 3)).toBe(true);
    expect(await flag(admin, T + 3)).toBe(false);
  });
});

describe("#501 AC-3 見ている人の待機で隠すのは今も管理できる時だけ（C-D7・2回目の重大2）", () => {
  it("#501 AC-3（C-D7・U5 印）: 部署のオーナー A と全体管理者 B が待ち、A をオーナーから外す（書き込める参加者のまま、A の行は期限内） → A には B の印、B には出ない、C には B の印。B が止めると C にも B にも出ない", async () => {
    const a = newWaitId();
    const b = newWaitId();
    await start({ actorId: ownerA, waitId: a, nowMs: T });
    await start({ actorId: admin, waitId: b, nowMs: T });
    await removeOwner(ownerA, deptA.id);
    expect(await closeCallRow(room, ownerA, a)).toMatchObject({
      stopped: 0,
      expires_at_ms: T + 30_000,
    });
    expect(await flag(ownerA, T + 1)).toBe(true);
    expect(await flag(admin, T + 1)).toBe(false);
    expect(await flag(x, T + 1)).toBe(true);
    await stop({ actorId: admin, waitId: b, nowMs: T + 2 });
    expect(await flag(x, T + 3)).toBe(false);
    expect(await flag(admin, T + 3)).toBe(false);
  });
});

describe("#501 AC-3 呼びかけた人の資格（C-D8）", () => {
  it("#501 AC-3（C-D8・U5 印）: 待機中にオーナーを外すと、期限の前でも印が消える", async () => {
    await start({ actorId: ownerA, waitId: newWaitId(), nowMs: T });
    expect(await flag(x, T + 1)).toBe(true);
    await removeOwner(ownerA, deptA.id);
    expect(await flag(x, T + 2)).toBe(false);
  });

  it("#501 AC-3（C-D8・U5 印）: 待機中に呼びかけた人（全体管理者）を無効化すると、期限の前でも印が消える", async () => {
    await start({ actorId: admin, waitId: newWaitId(), nowMs: T });
    expect(await flag(x, T + 1)).toBe(true);
    await deactivateUser(admin);
    expect(await flag(x, T + 2)).toBe(false);
  });

  it.each([
    ["元の部署だけのオーナー", () => ownerA, false],
    ["全体管理者", () => admin, true],
  ] as const)(
    "#501 AC-3（C-D8・3回目の軽微3・U5 印）: チャンネルの部署を A → B に変えると、%s の待機の印は %s",
    async (_label, caller, expected) => {
      await start({ actorId: caller(), waitId: newWaitId(), nowMs: T });
      expect(await flag(x, T + 1)).toBe(true);
      await env.DB.prepare(
        "UPDATE channels SET department_id = ? WHERE room_id = ?",
      )
        .bind(deptB.id, room)
        .run();
      expect(await flag(x, T + 2)).toBe(expected);
    },
  );

  it("#501 AC-3（C-D8）: 資格のない人（一般社員の参加者・他部署のオーナー）の開始・停止は、行・監査とも変わらず、Repository は偽を返す", async () => {
    for (const actorId of [x, ownerB]) {
      expect(await start({ actorId, waitId: newWaitId(), nowMs: T })).toBe(
        false,
      );
      expect(await stop({ actorId, waitId: newWaitId(), nowMs: T })).toBe(
        false,
      );
    }
    expect(await closeCallRowsOf(room)).toEqual([]);
    expect(await closeCallAudits(room)).toEqual([]);
  });

  it("#501 AC-3（C-D8・3回目の重大2）: 有効な回で、オーナーを外した状態で停止 → 監査・停止・掃除とも0件で偽。オーナーに戻した後 isCloseCallStopped は偽（行は停止していない）", async () => {
    const waitId = newWaitId();
    const oldWait = newWaitId();
    expect(await start({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    // 掃除の対象になる古い行（停止の batch の掃除が動けば消える）
    await insertCloseCallRow(
      row({
        called_by: admin,
        wait_id: oldWait,
        expires_at_ms: T + 5_000 - RETENTION_MS,
        stopped: 1,
      }),
    );
    await removeOwner(ownerA, deptA.id);
    expect(await stop({ actorId: ownerA, waitId, nowMs: T + 5_000 })).toBe(
      false,
    );
    expect(await closeCallRow(room, ownerA, waitId)).toEqual({
      channel_id: room,
      called_by: ownerA,
      wait_id: waitId,
      expires_at_ms: T + 30_000,
      stopped: 0,
    });
    expect(await closeCallRow(room, admin, oldWait)).not.toBeNull();
    expect(await stopAudits()).toEqual([]);
    expect(await startAudits()).toHaveLength(1);
    await makeOwner(ownerA, deptA.id);
    expect(await isStopped(ownerA, waitId)).toBe(false);
  });

  it("#501 AC-3（C-D8・3回目の重大2・U5 印）: 上の順で資格が戻った後、期限内なら第三の参加者に印が出る", async () => {
    const waitId = newWaitId();
    await start({ actorId: ownerA, waitId, nowMs: T });
    await removeOwner(ownerA, deptA.id);
    await stop({ actorId: ownerA, waitId, nowMs: T + 5_000 });
    await makeOwner(ownerA, deptA.id);
    expect(await flag(x, T + 10_000)).toBe(true);
  });

  it("#501 AC-3（C-D8・3回目の重大2）: 実際に停止済みの回への停止の再送では、書き込みは偽で、isCloseCallStopped は真", async () => {
    const waitId = newWaitId();
    await start({ actorId: ownerA, waitId, nowMs: T });
    expect(await stop({ actorId: ownerA, waitId, nowMs: T + 1_000 })).toBe(
      true,
    );
    expect(await stop({ actorId: ownerA, waitId, nowMs: T + 2_000 })).toBe(
      false,
    );
    expect(await isStopped(ownerA, waitId)).toBe(true);
    expect(await closeCallRow(room, ownerA, waitId)).toMatchObject({
      expires_at_ms: T + 1_000,
      stopped: 1,
    });
  });

  it("#501 AC-3（C-D8・統括の補足）: 別の人や別の部屋の同じ waitId だけが停止済みでも、本人のこの部屋の回は偽（行がない場合も、停止していない行がある場合も）", async () => {
    const waitId = newWaitId();
    await stop({ actorId: admin, waitId, nowMs: T });
    await stop({ channelId: other, actorId: ownerA, waitId, nowMs: T });
    expect(await closeCallRow(room, admin, waitId)).toMatchObject({
      stopped: 1,
    });
    expect(await closeCallRow(other, ownerA, waitId)).toMatchObject({
      stopped: 1,
    });
    expect(await isStopped(ownerA, waitId)).toBe(false);
    await insertCloseCallRow(row({ wait_id: waitId }));
    expect(await isStopped(ownerA, waitId)).toBe(false);
    // 対照：本人のほかの部屋の回は真
    expect(await isStopped(ownerA, waitId, other)).toBe(true);
  });

  it("#501 AC-3（C-D8・レビュー1回目の軽微3）: 同じ部屋・同じ人の別の回 A だけが停止済みなら、回 B は偽で A は真。B の停止が書き込みの時だけ管理できずに断られ、資格が戻った後も同じ", async () => {
    const stoppedWait = newWaitId();
    const pendingWait = newWaitId();
    await start({ actorId: ownerA, waitId: stoppedWait, nowMs: T });
    expect(
      await stop({ actorId: ownerA, waitId: stoppedWait, nowMs: T + 1_000 }),
    ).toBe(true);
    expect(await isStopped(ownerA, pendingWait)).toBe(false);
    expect(await isStopped(ownerA, stoppedWait)).toBe(true);
    await removeOwner(ownerA, deptA.id);
    expect(
      await stop({ actorId: ownerA, waitId: pendingWait, nowMs: T + 2_000 }),
    ).toBe(false);
    await makeOwner(ownerA, deptA.id);
    expect(await closeCallRow(room, ownerA, pendingWait)).toBeNull();
    expect(await isStopped(ownerA, pendingWait)).toBe(false);
    expect(await isStopped(ownerA, stoppedWait)).toBe(true);
  });
});

describe("#501 AC-3・AC-4 見る人の資格（C-D9）", () => {
  it("#501 AC-3（C-D9・U5 印）: 書き込める参加者には出て、未参加の読み手・無効な参加者には出ない", async () => {
    await start({ actorId: ownerA, waitId: newWaitId(), nowMs: T });
    expect(await shown(x, T + 1)).toBe(true);
    expect(await shown(z, T + 1)).toBe(false);
    await deactivateUser(y);
    expect(await shown(y, T + 1)).toBe(false);
  });

  it("#501 AC-3（C-D9・U5 印）: チャンネルの部署が無効（読み取り専用）の参加者には出ない（管理の資格は部署の有効性を見ないので、呼びかけた人の行は有効のまま）", async () => {
    await start({ actorId: ownerA, waitId: newWaitId(), nowMs: T });
    expect(await shown(x, T + 1)).toBe(true);
    await deactivateDepartment(deptA.id);
    expect(await shown(x, T + 2)).toBe(false);
  });

  it("#501 AC-3（C-D9・U5 印）: 待機の行がほかの部屋にだけある場合、この部屋には出ない", async () => {
    await start({
      channelId: other,
      actorId: ownerA,
      waitId: newWaitId(),
      nowMs: T,
    });
    expect(await shown(x, T + 1, other)).toBe(true);
    expect(await shown(x, T + 1)).toBe(false);
  });
});

describe("#501 AC-4 監査（C-D10）", () => {
  it('#501 AC-4（C-D10）: 開始で1件（detail はちょうど {"active":true}）、延長で0件、停止で1件（{"active":false}）、停止済みの再送・停止済みの回の開始・未知の回の停止・資格のない人では0件。detail に待機の識別子・タブがない', async () => {
    const waitId = newWaitId();
    const startTrace = closeCallTraceId();
    const stopTrace = closeCallTraceId();
    await start({ actorId: ownerA, waitId, nowMs: T, traceId: startTrace });
    await start({ actorId: ownerA, waitId, nowMs: T + 10_000 });
    await stop({
      actorId: ownerA,
      waitId,
      nowMs: T + 20_000,
      traceId: stopTrace,
    });
    await stop({ actorId: ownerA, waitId, nowMs: T + 21_000 });
    await start({ actorId: ownerA, waitId, nowMs: T + 22_000 });
    await stop({ actorId: ownerA, waitId: newWaitId(), nowMs: T + 23_000 });
    await start({ actorId: x, waitId: newWaitId(), nowMs: T + 24_000 });
    await stop({ actorId: x, waitId: newWaitId(), nowMs: T + 25_000 });
    const audits = await closeCallAudits(room);
    expect(audits).toEqual([
      {
        actor_id: ownerA,
        action: CLOSE_CALL_ACTION,
        target_type: "channel",
        target_id: room,
        result: "success",
        trace_id: startTrace,
        detail: '{"active":true}',
      },
      {
        actor_id: ownerA,
        action: CLOSE_CALL_ACTION,
        target_type: "channel",
        target_id: room,
        result: "success",
        trace_id: stopTrace,
        detail: '{"active":false}',
      },
    ]);
    for (const audit of audits) expect(audit.detail).not.toContain(waitId);
  });
});

describe("#501 AC-4 開始の掃除（C-D11）", () => {
  it("#501 AC-4（C-D11）: 資格のある人の開始で、そのチャンネルの期限の列が now − 600,000 以前の行が消え、1ミリ秒新しい行とほかのチャンネルの行は残る", async () => {
    const old = newWaitId();
    const newer = newWaitId();
    const elsewhere = newWaitId();
    await insertCloseCallRow(
      row({ wait_id: old, expires_at_ms: T - RETENTION_MS, stopped: 1 }),
    );
    await insertCloseCallRow(
      row({ wait_id: newer, expires_at_ms: T - RETENTION_MS + 1, stopped: 1 }),
    );
    await insertCloseCallRow(
      row({
        channel_id: other,
        wait_id: elsewhere,
        expires_at_ms: T - 2 * RETENTION_MS,
        stopped: 0,
      }),
    );
    const waitId = newWaitId();
    expect(await start({ actorId: admin, waitId, nowMs: T })).toBe(true);
    expect(await closeCallRow(room, ownerA, old)).toBeNull();
    expect(await closeCallRow(room, ownerA, newer)).not.toBeNull();
    expect(await closeCallRow(other, ownerA, elsewhere)).not.toBeNull();
    expect(await closeCallRow(room, admin, waitId)).not.toBeNull();
  });

  it("#501 AC-4（C-D11）: 資格のない人の開始では、古い行も消えない", async () => {
    const old = newWaitId();
    await insertCloseCallRow(
      row({ wait_id: old, expires_at_ms: T - 2 * RETENTION_MS, stopped: 1 }),
    );
    expect(await start({ actorId: x, waitId: newWaitId(), nowMs: T })).toBe(
      false,
    );
    expect(await closeCallRow(room, ownerA, old)).not.toBeNull();
  });

  it("#501 AC-4（C-D11）: 掃除で1件消え、同じ batch の書き込みが0行（停止済みの回の開始）の組で、Repository は偽（書き込みの文の結果）", async () => {
    const old = newWaitId();
    const waitId = newWaitId();
    await insertCloseCallRow(
      row({ wait_id: old, expires_at_ms: T - RETENTION_MS, stopped: 1 }),
    );
    await insertCloseCallRow(
      row({
        called_by: admin,
        wait_id: waitId,
        expires_at_ms: T - 1_000,
        stopped: 1,
      }),
    );
    expect(await start({ actorId: admin, waitId, nowMs: T })).toBe(false);
    expect(await closeCallRow(room, ownerA, old)).toBeNull();
    expect(await closeCallRow(room, admin, waitId)).toEqual(
      row({
        called_by: admin,
        wait_id: waitId,
        expires_at_ms: T - 1_000,
        stopped: 1,
      }),
    );
  });
});

describe("#501 AC-4 停止の掃除（C-D12）", () => {
  it("#501 AC-4（C-D12）: 資格のある人の停止で古い行が消え、今止めた行は（期限が古くても）停止の時刻を入れて残り、停止の監査が1件", async () => {
    const old = newWaitId();
    const waitId = newWaitId();
    await insertCloseCallRow(
      row({
        called_by: admin,
        wait_id: old,
        expires_at_ms: T - RETENTION_MS,
        stopped: 1,
      }),
    );
    await insertCloseCallRow(
      row({ wait_id: waitId, expires_at_ms: T - 700_000, stopped: 0 }),
    );
    expect(await stop({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await closeCallRow(room, admin, old)).toBeNull();
    expect(await closeCallRow(room, ownerA, waitId)).toEqual(
      row({ wait_id: waitId, expires_at_ms: T, stopped: 1 }),
    );
    expect(await stopAudits()).toHaveLength(1);
  });

  it("#501 AC-4（C-D12）: 資格のない人の停止では、何も消えない", async () => {
    const old = newWaitId();
    await insertCloseCallRow(
      row({ wait_id: old, expires_at_ms: T - 2 * RETENTION_MS, stopped: 1 }),
    );
    expect(await stop({ actorId: x, waitId: newWaitId(), nowMs: T })).toBe(
      false,
    );
    expect(await closeCallRow(room, ownerA, old)).not.toBeNull();
  });

  it("#501 AC-4（C-D12・3回目の軽微4 ①）: 未知の回の停止（書き込み1・掃除0）→ 真", async () => {
    const waitId = newWaitId();
    expect(await stop({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await closeCallRowsOf(room)).toEqual([
      row({ wait_id: waitId, expires_at_ms: T, stopped: 1 }),
    ]);
  });

  it("#501 AC-4（C-D12・3回目の軽微4 ②）: 停止済みの回への停止の再送で、別の古い行が掃除で1件消える（書き込み0・掃除1）→ 偽", async () => {
    const waitId = newWaitId();
    const old = newWaitId();
    await stop({ actorId: ownerA, waitId, nowMs: T });
    await insertCloseCallRow(
      row({
        called_by: admin,
        wait_id: old,
        expires_at_ms: T + 1_000 - RETENTION_MS,
        stopped: 1,
      }),
    );
    expect(await stop({ actorId: ownerA, waitId, nowMs: T + 1_000 })).toBe(
      false,
    );
    expect(await closeCallRow(room, admin, old)).toBeNull();
    expect(await closeCallRow(room, ownerA, waitId)).toEqual(
      row({ wait_id: waitId, expires_at_ms: T, stopped: 1 }),
    );
  });

  it("#501 AC-4（C-D12・統括の補足）: 停止から10分を過ぎた同じ回の停止の再送（時刻 0 に停止、700,000 に再送）は、書き込み0行で、その要求自身の掃除で行が消え、isCloseCallStopped は偽（掃除の後に行がない）", async () => {
    const waitId = newWaitId();
    expect(await stop({ actorId: ownerA, waitId, nowMs: T })).toBe(true);
    expect(await stop({ actorId: ownerA, waitId, nowMs: T + 700_000 })).toBe(
      false,
    );
    expect(await closeCallRow(room, ownerA, waitId)).toBeNull();
    expect(await isStopped(ownerA, waitId)).toBe(false);
    expect(await stopAudits()).toEqual([]);
  });
});

describe("#501 AC-4 アーカイブで停止（C-D13・C-239）", () => {
  /** 確定の時刻（ミリ秒の端数が 0 でない値に固定し、端数を落とす誤りも捉える） */
  const ARCHIVE_MS = T + 5_457;
  const sorted = (ids: string[]) => [...ids].sort();

  async function archive(options: {
    recipientIds?: string[];
    version?: number;
  }) {
    const version = options.version ?? (await channelVersion(room));
    return withChannels(env, (r) =>
      r.archive({
        roomId: room,
        actorId: ownerA,
        version,
        reason: null,
        eventId: testId("ARCV"),
        recipientIds: options.recipientIds ?? sorted([admin, x, y]),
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
        actorId: ownerA,
        version,
        eventId: event.id,
        recipientIds: sorted([admin, x, y]),
        traceId: manageTraceId(),
      }),
    );
  }

  it("#501 AC-4（C-D13）: アーカイブの batch で有効な待機が停止になり、期限の列は確定の時刻のミリ秒。同じ部屋の停止済みの行は元の停止の時刻のまま、ほかの部屋の有効な行は変わらない。停止の監査は増えない", async () => {
    const active = newWaitId();
    const already = newWaitId();
    const elsewhere = newWaitId();
    await start({ actorId: ownerA, waitId: active, nowMs: T });
    await stop({ actorId: admin, waitId: already, nowMs: T - 1_000 });
    await start({
      channelId: other,
      actorId: ownerA,
      waitId: elsewhere,
      nowMs: T,
    });
    const otherBefore = await closeCallRow(other, ownerA, elsewhere);
    const auditsBefore = await closeCallAudits(room);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(ARCHIVE_MS);
    expect(await archive({})).not.toBeNull();
    vi.useRealTimers();
    expect(await closeCallRow(room, ownerA, active)).toEqual(
      row({ wait_id: active, expires_at_ms: ARCHIVE_MS, stopped: 1 }),
    );
    expect(await closeCallRow(room, admin, already)).toEqual(
      row({
        called_by: admin,
        wait_id: already,
        expires_at_ms: T - 1_000,
        stopped: 1,
      }),
    );
    expect(await closeCallRow(other, ownerA, elsewhere)).toEqual(otherBefore);
    expect(await closeCallAudits(room)).toEqual(auditsBefore);
  });

  it("#501 AC-4（C-D13・U5 印）: アーカイブの後、参加者に呼びかけの印は出ない", async () => {
    await start({ actorId: ownerA, waitId: newWaitId(), nowMs: T });
    expect(await flag(x, T + 1)).toBe(true);
    expect(await archive({})).not.toBeNull();
    expect(await flag(x, T + 2)).toBe(false);
  });

  it.each([
    [
      "版の不一致",
      async () => archive({ version: (await channelVersion(room)) + 5 }),
    ],
    ["宛先の変更", () => archive({ recipientIds: [x] })],
    [
      "最後の UPDATE の失敗",
      async () => {
        await env.DB.exec(
          "CREATE TRIGGER unit_fail_501_close_call_archive BEFORE UPDATE OF deleted_at ON channels WHEN NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'unit test failure'); END",
        );
        return archive({});
      },
    ],
  ] as const)(
    "#501 AC-4（C-D13）: %s で取り消されたアーカイブの batch では、待機の行は停止していないまま",
    async (label, run) => {
      const waitId = newWaitId();
      await start({ actorId: ownerA, waitId, nowMs: T });
      const error = await run().then(
        () => null,
        (e: unknown) => e,
      );
      if (label === "最後の UPDATE の失敗") expect(error).toBeInstanceOf(Error);
      else expect(error).toBeInstanceOf(ChannelManageConflictError);
      expect(await closeCallRow(room, ownerA, waitId)).toEqual(
        row({ wait_id: waitId }),
      );
    },
  );

  it("#501 AC-4（C-D13・第2版の指摘4）: アーカイブ → 復元 → 古い回の延長は断り（行は停止のまま）、新しい回は通常どおり", async () => {
    const oldWait = newWaitId();
    await start({ actorId: ownerA, waitId: oldWait, nowMs: T });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(ARCHIVE_MS);
    expect(await archive({})).not.toBeNull();
    vi.useRealTimers();
    expect(await restore()).not.toBeNull();
    expect(
      await start({
        actorId: ownerA,
        waitId: oldWait,
        nowMs: ARCHIVE_MS + 1_000,
      }),
    ).toBe(false);
    expect(await closeCallRow(room, ownerA, oldWait)).toMatchObject({
      expires_at_ms: ARCHIVE_MS,
      stopped: 1,
    });
    const fresh = newWaitId();
    expect(
      await start({
        actorId: ownerA,
        waitId: fresh,
        nowMs: ARCHIVE_MS + 1_000,
      }),
    ).toBe(true);
    expect(await closeCallRow(room, ownerA, fresh)).toMatchObject({
      expires_at_ms: ARCHIVE_MS + 31_000,
      stopped: 0,
    });
  });

  it("#501 AC-4（C-D13・レビュー1回目の軽微3）: 確定した人以外の未停止の行と、期限切れの未停止の行も停止になり、復元の後の古い延長は断る（行は停止のまま、開始の監査は増えない）", async () => {
    const othersWait = newWaitId();
    const expiredWait = newWaitId();
    await start({ actorId: admin, waitId: othersWait, nowMs: T });
    // 期限は切れているが、掃除の前（期限から10分以内）なので、延長すれば戻る行
    await insertCloseCallRow(
      row({ wait_id: expiredWait, expires_at_ms: T - 1_000 }),
    );
    expect(await closeCallRow(room, admin, othersWait)).toEqual(
      row({ called_by: admin, wait_id: othersWait }),
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(ARCHIVE_MS);
    expect(await archive({})).not.toBeNull();
    vi.useRealTimers();
    expect(await closeCallRow(room, admin, othersWait)).toEqual(
      row({
        called_by: admin,
        wait_id: othersWait,
        expires_at_ms: ARCHIVE_MS,
        stopped: 1,
      }),
    );
    expect(await closeCallRow(room, ownerA, expiredWait)).toEqual(
      row({ wait_id: expiredWait, expires_at_ms: ARCHIVE_MS, stopped: 1 }),
    );
    expect(await restore()).not.toBeNull();
    const startsBefore = await startAudits();
    expect(
      await start({
        actorId: admin,
        waitId: othersWait,
        nowMs: ARCHIVE_MS + 1_000,
      }),
    ).toBe(false);
    expect(
      await start({
        actorId: ownerA,
        waitId: expiredWait,
        nowMs: ARCHIVE_MS + 1_000,
      }),
    ).toBe(false);
    expect(await closeCallRow(room, admin, othersWait)).toMatchObject({
      expires_at_ms: ARCHIVE_MS,
      stopped: 1,
    });
    expect(await closeCallRow(room, ownerA, expiredWait)).toMatchObject({
      expires_at_ms: ARCHIVE_MS,
      stopped: 1,
    });
    expect(await isStopped(admin, othersWait)).toBe(true);
    expect(await isStopped(ownerA, expiredWait)).toBe(true);
    expect(await startAudits()).toEqual(startsBefore);
  });
});

describe("#501 AC-4 管理の資格の部品（C-D15・2.2）", () => {
  // 期待は C-239 と既存の channel-manage.db.test.ts 161〜187行の表から、試験の側で独立に決める：
  //   管理できる＝全体管理者（会社の範囲）か、チャンネルの部署のオーナー。会社直属は全体管理者だけ。操作者が有効であること
  type ChannelKey = "A" | "B" | "会社直属";
  type ActorKey = "admin" | "ownerA" | "ownerB" | "x" | "無効な全体管理者";
  const cases: [ActorKey, ChannelKey, boolean][] = [
    ["admin", "A", true],
    ["admin", "B", true],
    ["admin", "会社直属", true],
    ["ownerA", "A", true],
    ["ownerA", "B", false],
    ["ownerA", "会社直属", false],
    ["ownerB", "A", false],
    ["ownerB", "B", true],
    ["x", "A", false],
    ["x", "会社直属", false],
    ["無効な全体管理者", "A", false],
    ["無効な全体管理者", "会社直属", false],
  ];

  async function prepare(actorKey: ActorKey, channelKey: ChannelKey) {
    const departmentId =
      channelKey === "A" ? deptA.id : channelKey === "B" ? deptB.id : null;
    const target = await insertManagedChannel(`501呼びかけ部品${channelKey}`, {
      departmentId,
      members: [x],
    });
    // 全体管理者は1人だけ（user_role_assignments の一意の制約）なので、無効な全体管理者は admin を無効にして作る
    if (actorKey === "無効な全体管理者") {
      await deactivateUser(admin);
      return { target, actorId: admin };
    }
    return { target, actorId: { admin, ownerA, ownerB, x }[actorKey] };
  }

  async function truthOf(query: SQL): Promise<boolean> {
    const rows = await withDatabase(env, (db) => db.all<{ ok: number }>(query));
    expect(rows).toHaveLength(1);
    return rows[0]?.ok === 1;
  }

  /** 外側の表 k（channel_id・called_by）を作り、列の式を部品に渡す */
  const outer = (target: string, actorId: string) =>
    sql`FROM (SELECT ${target} AS channel_id, ${actorId} AS called_by) k`;

  it.each(cases)(
    "#501 AC-4（C-D15）: channelManagerSql に %s を、%s のチャンネルで渡す → 文字列でも列の式でも %s",
    async (actorKey, channelKey, expected) => {
      const { target, actorId } = await prepare(actorKey, channelKey);
      expect(
        await truthOf(
          sql`SELECT EXISTS (SELECT 1 FROM channels c WHERE c.room_id = ${target} AND ${channelManagerSql(actorId)}) AS ok`,
        ),
      ).toBe(expected);
      expect(
        await truthOf(
          sql`SELECT EXISTS (SELECT 1 FROM channels c WHERE c.room_id = k.channel_id AND ${channelManagerSql(sql`k.called_by`)}) AS ok ${outer(target, actorId)}`,
        ),
      ).toBe(expected);
    },
  );

  it.each(cases)(
    "#501 AC-4（C-D15）: composerManagerSql に %s を、%s の通常のチャンネルで渡す → 文字列でも列の式でも %s",
    async (actorKey, channelKey, expected) => {
      const { target, actorId } = await prepare(actorKey, channelKey);
      expect(
        await truthOf(sql`SELECT ${composerManagerSql(target, actorId)} AS ok`),
      ).toBe(expected);
      expect(
        await truthOf(
          sql`SELECT ${composerManagerSql(sql`k.channel_id`, sql`k.called_by`)} AS ok ${outer(target, actorId)}`,
        ),
      ).toBe(expected);
    },
  );
});

describe("#501 AC-3 一覧4関数の印と時刻（C-D16・第2版の指摘7）", () => {
  type Lister = (
    parentId: string,
    viewerId: string,
    nowMs?: number,
  ) => Promise<{ readState: { closeCall: boolean } | null }>;
  const listers: [string, Lister][] = [
    [
      "最新（listLatest）",
      (_p, viewer, nowMs) =>
        withMessages(env, (r) =>
          nowMs === undefined
            ? r.listLatest(room, 10, undefined, viewer)
            : r.listLatest(room, 10, undefined, viewer, nowMs),
        ),
    ],
    [
      "続き（listAfter）",
      (_p, viewer, nowMs) =>
        withMessages(env, (r) =>
          nowMs === undefined
            ? r.listAfter(room, ZERO, 10, viewer)
            : r.listAfter(room, ZERO, 10, viewer, nowMs),
        ),
    ],
    [
      "返信の最新（listRepliesLatest）",
      (parentId, viewer, nowMs) =>
        withMessages(env, (r) =>
          nowMs === undefined
            ? r.listRepliesLatest(parentId, 10, undefined, viewer)
            : r.listRepliesLatest(parentId, 10, undefined, viewer, nowMs),
        ),
    ],
    [
      "返信の続き（listRepliesAfter）",
      (parentId, viewer, nowMs) =>
        withMessages(env, (r) =>
          nowMs === undefined
            ? r.listRepliesAfter(parentId, ZERO, 10, viewer)
            : r.listRepliesAfter(parentId, ZERO, 10, viewer, nowMs),
        ),
    ],
  ];

  it.each(listers)(
    "#501 AC-3（C-D16・U5 印）: %s は readState.closeCall を返し、nowMs が期限の 1 ミリ秒前（29,999）なら真、期限ちょうど（30,000）なら偽",
    async (_label, list) => {
      const parentId = await seedParent(room, x, ++parentNo);
      await insertCloseCallRow(
        row({ wait_id: newWaitId(), expires_at_ms: T + 30_000 }),
      );
      expect((await list(parentId, x, T + 29_999)).readState?.closeCall).toBe(
        true,
      );
      expect((await list(parentId, x, T + 30_000)).readState?.closeCall).toBe(
        false,
      );
    },
  );

  it.each(listers)(
    "#501 AC-3（C-D16・U5 印）: %s は nowMs を省いた4引数の呼び出しも動き、実際の時計で判定する",
    async (_label, list) => {
      const parentId = await seedParent(room, x, ++parentNo);
      const waitId = newWaitId();
      await insertCloseCallRow(
        row({ wait_id: waitId, expires_at_ms: Date.now() + 600_000 }),
      );
      expect((await list(parentId, x)).readState?.closeCall).toBe(true);
      await env.DB.prepare(
        "UPDATE channel_close_calls SET expires_at_ms = ? WHERE wait_id = ?",
      )
        .bind(Date.now() - 1_000, waitId)
        .run();
      expect((await list(parentId, x)).readState?.closeCall).toBe(false);
    },
  );
});

type Recorded = { sql: string; params: unknown[] };

/** 実際に発行した文と値を記録する D1（元の D1 の動作は変えない。batch の文も prepare を通るので記録される） */
function recordingDb(statements: Recorded[]): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare")
        return (query: string) => {
          const entry: Recorded = { sql: query, params: [] };
          statements.push(entry);
          return new Proxy(target.prepare(query), {
            get(stmt, key) {
              if (key === "bind")
                return (...values: unknown[]) => {
                  entry.params = values;
                  return stmt.bind(...values);
                };
              const value: unknown = Reflect.get(stmt, key, stmt);
              return typeof value === "function" ? value.bind(stmt) : value;
            },
          });
        };
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function planOf(entry: Recorded): Promise<string[]> {
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${entry.sql}`)
    .bind(...entry.params)
    .all<{ detail: string }>();
  return results.map((r) => r.detail);
}

// 別名を付けた表は EXPLAIN に別名で出るため、索引の名前（表の名前を含む主キーの自動の索引）で判定する
const USES_PRIMARY_KEY =
  /SEARCH \S+ USING (?:COVERING )?INDEX sqlite_autoindex_channel_close_calls_1 \(channel_id=\?/;
const FROM_TABLE = /\bfrom\s+"?channel_close_calls"?/gi;

describe("#501 AC-4 実行計画（C-D17）", () => {
  it("#501 AC-4（C-D17）: 印の条件（ほかの人の待機・見ている人の待機）と、開始・停止の掃除は、channel_close_calls を参照するたびに主キーの索引で channel_id から探す", async () => {
    const statements: Recorded[] = [];
    await withDatabase({ ...env, DB: recordingDb(statements) }, async (db) => {
      const composers = createChannelComposerRepository(db);
      await composers.startCloseCall(
        startCloseCallInput({
          channelId: room,
          actorId: ownerA,
          waitId: newWaitId(),
          nowMs: T,
        }),
      );
      await composers.stopCloseCall(
        stopCloseCallInput({
          channelId: room,
          actorId: admin,
          waitId: newWaitId(),
          nowMs: T,
        }),
      );
      await createMessageRepository(db).listLatest(room, 10, undefined, x, T);
    });
    const touching = statements.filter((entry) =>
      /channel_close_calls/i.test(entry.sql),
    );
    const cleanups = touching.filter((entry) =>
      /^\s*delete\b/i.test(entry.sql),
    );
    const flags = touching.filter((entry) => /^\s*select\b/i.test(entry.sql));
    expect(cleanups).toHaveLength(2);
    expect(flags).toHaveLength(1);
    for (const entry of [...cleanups, ...flags]) {
      const references = entry.sql.match(FROM_TABLE)?.length ?? 0;
      expect(references).toBeGreaterThan(0);
      const plan = await planOf(entry);
      expect(plan.filter((line) => USES_PRIMARY_KEY.test(line)).length).toBe(
        references,
      );
    }
    // 印は「ほかの人の待機」「見ている人の待機」の2つの参照を持つ
    expect(flags[0]?.sql.match(FROM_TABLE)?.length).toBe(2);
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

describe("#501 AC-4 外部キーの CASCADE（C-D14）", () => {
  it("#501 AC-4（C-D14）: 物理削除の確定（purgeFinalStatements）の後、そのチャンネルの待機の行は0件。ほかのチャンネルの行は残り、外部キーの違反がない", async () => {
    const elsewhere = newWaitId();
    await insertCloseCallRow(row({ channel_id: other, wait_id: elsewhere }));
    purgeRooms.add(room);
    await markArchived(room, admin);
    await insertCloseCallRow(row({ wait_id: newWaitId(), stopped: 1 }));
    await insertCloseCallRow(row({ called_by: admin, wait_id: newWaitId() }));
    await markPurging(room, admin);
    const finalized = await withChannelPurges(env, async (repository) => {
      const token = await repository.acquireLease(room, 60_000);
      if (token === null) throw new Error("削除の貸し出しを取れませんでした");
      return repository.finalize(room, token);
    });
    expect(finalized).toBe(true);
    expect(await closeCallRowsOf(room)).toEqual([]);
    expect(await closeCallRow(other, ownerA, elsewhere)).not.toBeNull();
    expect(await foreignKeyViolations()).toEqual([]);
  });

  describe("cleanup.sql（2つの経路を別々に確かめる）", () => {
    const OUTSIDER_DEPT = testId("501CCOUTDEPT");
    const OUTSIDER_ROOM = testId("501CCOUTROOM");
    const OUTSIDER_USER = testId("501CCOUTUSER");

    beforeEach(async () => {
      // テストの識別子（[UNIT_TEST]・testuser_）に当たらない部署・利用者・チャンネル（cleanup.sql が消してはいけないもの）
      await env.DB.prepare(
        "INSERT INTO departments (id, name, name_normalized, is_active, created_at) VALUES (?, ?, ?, 1, ?)",
      )
        .bind(
          OUTSIDER_DEPT,
          "対象外の部署501呼びかけ",
          "対象外の部署501呼びかけ",
          "2026-11-09T00:00:00.000Z",
        )
        .run();
      await insertUser("outsider_closecall_001", OUTSIDER_DEPT, {
        id: OUTSIDER_USER,
      });
      await insertChannel({
        name: "対象外のチャンネル501呼びかけ",
        purpose: "normal",
        departmentId: OUTSIDER_DEPT,
        id: OUTSIDER_ROOM,
      });
      await insertMember(OUTSIDER_ROOM, x);
      await insertMember(OUTSIDER_ROOM, OUTSIDER_USER);
    });

    afterEach(async () => {
      // 対象外のデータを、外部キーの順に自分で消す。表がまだない（Red）ときも残りは必ず行う
      try {
        await env.DB.prepare(
          "DELETE FROM channel_close_calls WHERE channel_id = ?1 OR called_by = ?2",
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

    it("#501 AC-4（C-D14）: 試験の部署のチャンネルの行はチャンネルの削除で、残すチャンネル上の試験の利用者の行は利用者の削除で消え、無関係の行は残る。外部キーの違反がない", async () => {
      const viaChannel = row({ called_by: x, wait_id: newWaitId() });
      const viaUser = row({
        channel_id: OUTSIDER_ROOM,
        called_by: x,
        wait_id: newWaitId(),
      });
      const unrelated = row({
        channel_id: OUTSIDER_ROOM,
        called_by: OUTSIDER_USER,
        wait_id: newWaitId(),
      });
      for (const r of [viaChannel, viaUser, unrelated])
        await insertCloseCallRow(r);
      const exists = async (r: CloseCallRow) =>
        (await closeCallRow(r.channel_id, r.called_by, r.wait_id)) !== null;
      // 1文ずつ流し、どの文の後で行が消えたかを記録する（外部キーの違反があれば、その文で失敗する）
      const removedBy = new Map<string, string>();
      for (const statement of statementsOf(cleanupSql)) {
        await env.DB.prepare(statement).all();
        for (const [name, r] of [
          ["viaChannel", viaChannel],
          ["viaUser", viaUser],
        ] as const)
          if (!removedBy.has(name) && !(await exists(r)))
            removedBy.set(name, statement);
      }
      expect(removedBy.get("viaChannel")).toMatch(/^DELETE FROM channels\b/);
      expect(removedBy.get("viaUser")).toMatch(/^DELETE FROM users\b/);
      expect(await exists(unrelated)).toBe(true);
      expect(await foreignKeyViolations()).toEqual([]);
    });
  });
});
