// #501 PR-B1 AC-4：書き込み中の表（channel_composers）が、migration の適用の後に計画どおりの形で D1 にあることを確かめる
// （計画 第2版 第3.3節 B1-SC1、第3.2節(1) の表。Skill「data-access-drizzle」の migration と schema の一致）。
// 期待値は計画の表から書く：列（channel_id・user_id・tab_id は TEXT、seq・reported_at_ms は INTEGER、state は TEXT。すべて NOT NULL）、
//   主キー（channel_id, user_id, tab_id）、外部キー（channels.room_id・users.id、どちらも ON DELETE CASCADE）、
//   CHECK（seq >= 1、state は composing・ended）、索引は足さない（主キーの自動の索引だけ）。本文・欄の種類・氏名の列は持たない。
// データは架空（testuser_501sc_、[UNIT_TEST]、@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BASE_MS,
  cleanupComposerRows,
  composerRowsOf,
  insertComposerRow,
  newTabId,
} from "../../test/channel-composer-fixtures";
import {
  cleanupChannelManageScenario,
  insertManagedChannel,
} from "../../test/channel-manage-fixtures";
import { insertDepartment, insertUser, testId } from "../../test/role-fixtures";

const TABLE = "channel_composers";

let channelId: string;
let userId: string;

beforeEach(async () => {
  const departmentId = await insertDepartment("501書き込み表");
  userId = await insertUser("testuser_501sc_user", departmentId);
  channelId = await insertManagedChannel("501書き込み表", {
    departmentId,
    members: [userId],
  });
});

afterEach(async () => {
  try {
    expect(await cleanupComposerRows()).toBe(0);
  } finally {
    await cleanupChannelManageScenario();
  }
});

/** 1行を入れてみて、失敗したら誤りの文を返す（成功なら null） */
async function insertError(row: {
  channel_id: unknown;
  user_id: unknown;
  tab_id: unknown;
  seq: unknown;
  state: unknown;
  reported_at_ms: unknown;
}): Promise<string | null> {
  try {
    await env.DB.prepare(
      `INSERT INTO ${TABLE} (channel_id, user_id, tab_id, seq, state, reported_at_ms) VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        row.channel_id,
        row.user_id,
        row.tab_id,
        row.seq,
        row.state,
        row.reported_at_ms,
      )
      .run();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const valid = () => ({
  channel_id: channelId,
  user_id: userId,
  tab_id: newTabId(),
  seq: 1,
  state: "composing",
  reported_at_ms: BASE_MS,
});

describe("#501 AC-4 書き込み中の表（B1-SC1）", () => {
  it("#501 AC-4（B1-SC1）: 表があり、列は6つ（型・NOT NULL・主キーの順が計画どおり）。本文などの列を持たない", async () => {
    const table = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
      .bind(TABLE)
      .first<{ name: string }>();
    expect(table).toEqual({ name: TABLE });
    const { results } = await env.DB.prepare(
      `SELECT name, type, "notnull" AS not_null, pk FROM pragma_table_info('${TABLE}') ORDER BY cid`,
    ).all<{ name: string; type: string; not_null: number; pk: number }>();
    expect(results.map((c) => ({ ...c, type: c.type.toUpperCase() }))).toEqual([
      { name: "channel_id", type: "TEXT", not_null: 1, pk: 1 },
      { name: "user_id", type: "TEXT", not_null: 1, pk: 2 },
      { name: "tab_id", type: "TEXT", not_null: 1, pk: 3 },
      { name: "seq", type: "INTEGER", not_null: 1, pk: 0 },
      { name: "state", type: "TEXT", not_null: 1, pk: 0 },
      { name: "reported_at_ms", type: "INTEGER", not_null: 1, pk: 0 },
    ]);
  });

  it("#501 AC-4（B1-SC1）: 外部キーは channels.room_id と users.id で、どちらも ON DELETE CASCADE", async () => {
    const { results } = await env.DB.prepare(
      `SELECT "table" AS target, "from" AS source, "to" AS column_name, on_delete FROM pragma_foreign_key_list('${TABLE}') ORDER BY "from"`,
    ).all<{
      target: string;
      source: string;
      column_name: string;
      on_delete: string;
    }>();
    expect(results).toEqual([
      {
        target: "channels",
        source: "channel_id",
        column_name: "room_id",
        on_delete: "CASCADE",
      },
      {
        target: "users",
        source: "user_id",
        column_name: "id",
        on_delete: "CASCADE",
      },
    ]);
  });

  it("#501 AC-4（B1-SC1）: 索引は主キーの自動の索引だけ（足さない）", async () => {
    const { results } = await env.DB.prepare(
      `SELECT name, origin FROM pragma_index_list('${TABLE}') ORDER BY name`,
    ).all<{ name: string; origin: string }>();
    expect(results).toEqual([
      { name: `sqlite_autoindex_${TABLE}_1`, origin: "pk" },
    ]);
  });

  it("#501 AC-4（B1-SC1）: 定義に seq と state の CHECK がある", async () => {
    const row = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
      .bind(TABLE)
      .first<{ sql: string }>();
    expect(row?.sql).toMatch(/CHECK\s*\(.*seq.*>=\s*1/is);
    expect(row?.sql).toMatch(/CHECK\s*\(.*state.*composing.*ended/is);
  });

  it("#501 AC-4（B1-SC1 対照）: 計画どおりの行（seq 1・composing、seq 2・ended）は入る", async () => {
    expect(await insertError(valid())).toBeNull();
    await insertComposerRow({ ...valid(), seq: 2, state: "ended" });
    expect(await composerRowsOf(channelId)).toHaveLength(2);
  });

  it.each([
    ["seq が 0", { seq: 0 }, /CHECK constraint failed/i],
    ["seq が負", { seq: -1 }, /CHECK constraint failed/i],
    ["state が他の値", { state: "typing" }, /CHECK constraint failed/i],
    ["reported_at_ms が NULL", { reported_at_ms: null }, /NOT NULL/i],
    [
      "存在しないチャンネル",
      { channel_id: testId("501SCNONE") },
      /FOREIGN KEY/i,
    ],
    ["存在しない利用者", { user_id: testId("501SCNOUSER") }, /FOREIGN KEY/i],
  ] as const)(
    "#501 AC-4（B1-SC1）: %s の挿入は失敗し、行は増えない",
    async (_label, override, pattern) => {
      expect(await insertError({ ...valid(), ...override })).toMatch(pattern);
      expect(await composerRowsOf(channelId)).toEqual([]);
    },
  );

  it("#501 AC-4（B1-SC1）: 同じチャンネル・利用者・タブの2行目は主キーで断る", async () => {
    const row = valid();
    expect(await insertError(row)).toBeNull();
    expect(await insertError({ ...row, seq: 2 })).toMatch(
      /UNIQUE constraint failed|PRIMARY KEY/i,
    );
    expect(await composerRowsOf(channelId)).toHaveLength(1);
  });
});
