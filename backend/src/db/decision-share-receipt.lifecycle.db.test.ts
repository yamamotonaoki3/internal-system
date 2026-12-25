// #564 AC-1・AC-4：決定共有の受付の表の一生（実装より先に書く試験。修正前は失敗する）。
//   案件の部屋の投稿を物理的に消すと、その投稿の受付も一緒に消える（受付だけが残らない。DB の参照の連動で、どの版のコードでも効く）
//   共通のテストデータの削除（backend/db/seeds/cleanup.sql）は、案件の部屋の共有の投稿と受付を外部キー違反なく消し、受付の残りが 0
//   受付の表を作る migration を、既存の行がある DB に当てても、messages の行は変わらず、受付は作られない
//   実際の受付の表で起こした一意の違反の文が、複合（sender_id, operation_key）と単独（message_id）で区別できる形である
// 案件の投稿の物理削除の画面・API はまだ無い（別の課題）ため、物理削除は DB の行の削除で作る。通常のチャンネルの物理削除の経路では代用しない。
// 受付の表の名前は test/decision-share-fixtures.ts の RECEIPT_TABLE（設計の案に合わせた仮の名前）。表が無い間は、表の有無の確認で失敗する。
// migration の更新は、テストだけで使う空の D1（MIGRATION_UPGRADE_DB）で行う。migration は番号で決め打ちせず、受付の表を作る内容で選ぶ。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cleanupSql from "../../db/seeds/cleanup.sql?raw";
import { apiRequest } from "../../test/api-request";
import {
  cleanupCaseRoomWorld,
  messageCountIn,
  seedRoomMessage,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import {
  RECEIPT_TABLE,
  receiptCountOf,
} from "../../test/decision-share-fixtures";

const testEnv = env as typeof env & {
  TEST_MIGRATIONS: D1Migration[];
  MIGRATION_UPGRADE_DB?: D1Database;
};

let cw: CaseRoomWorld;

type Created = { id: string; roomId: string; createdAt: string };

async function share(key: string, body = "[UNIT_TEST]564決まった内容") {
  const res = await apiRequest(
    "POST",
    `/api/rooms/${cw.open.roomId}/messages`,
    {
      token: cw.w.memberS1.token,
      body: { body, mentions: [], decisionShareKey: key },
    },
  );
  expect(res.status).toBe(201);
  return (await res.json()) as Created;
}

async function tableExists(db: D1Database, name: string): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .bind(name)
    .first<{ n: number }>();
  return (row?.n ?? 0) > 0;
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("失敗するはずの文が成功しました");
}

/** 原因を最大5段たどり、文の一覧を返す */
function messagesOf(error: unknown): string[] {
  const found: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    found.push(current.message);
    current = current.cause;
  }
  return found;
}

/** cleanup.sql をコメント行を除いて文ごとに分ける */
function statementsOf(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((text) => text.trim().replace(/;$/, ""))
    .filter((text) => text.length > 0);
}

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  cw = await setupCaseRoomWorld(5650);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupCaseRoomWorld();
});

describe("#564 AC-1 案件の部屋の投稿の物理削除と後始末で、受付も消える", () => {
  it("#564 AC-1: 案件の部屋の共有の投稿の行を物理的に消すと、その受付も消え、ほかの受付は残る", async () => {
    const removed = await share(crypto.randomUUID());
    const kept = await share(crypto.randomUUID());
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(2);
    await env.DB.prepare("DELETE FROM messages WHERE id = ?")
      .bind(removed.id)
      .run();
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
    const left = await env.DB.prepare(
      `SELECT message_id AS id FROM ${RECEIPT_TABLE} WHERE sender_id = ?`,
    )
      .bind(cw.w.memberS1.id)
      .all<{ id: string }>();
    expect(left.results.map((row) => row.id)).toEqual([kept.id]);
  });

  it("#564 AC-1: 共通のテストデータの削除（cleanup.sql）は、案件の部屋の共有の投稿と受付を外部キー違反なく消し、受付の残りが 0", async () => {
    await share(crypto.randomUUID());
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
    await env.DB.batch(
      statementsOf(cleanupSql).map((text) => env.DB.prepare(text)),
    );
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ${RECEIPT_TABLE}`,
    ).first<{ n: number }>();
    expect(row?.n).toBe(0);
  });
});

describe("#564 AC-1 実際の受付の表での一意の違反の文", () => {
  it("#564 AC-1: 実際の受付の表で、複合（sender_id, operation_key）と単独（message_id）の違反の文が区別できる形になる", async () => {
    expect(await tableExists(env.DB, RECEIPT_TABLE)).toBe(true);
    const a = await share(crypto.randomUUID());
    const b = await share(crypto.randomUUID());
    const composite = await errorOf(() =>
      env.DB.prepare(
        `UPDATE ${RECEIPT_TABLE} SET operation_key = (SELECT operation_key FROM ${RECEIPT_TABLE} WHERE message_id = ?) WHERE message_id = ?`,
      )
        .bind(b.id, a.id)
        .run(),
    );
    const single = await errorOf(() =>
      env.DB.prepare(
        `UPDATE ${RECEIPT_TABLE} SET message_id = ? WHERE message_id = ?`,
      )
        .bind(b.id, a.id)
        .run(),
    );
    expect(messagesOf(composite)[0]).toMatch(
      /^(?:D1_ERROR: )?UNIQUE constraint failed: decision_share_receipts\.sender_id, decision_share_receipts\.operation_key(?:$|:)/,
    );
    const [singleMessage] = messagesOf(single);
    expect(singleMessage).toMatch(
      /^(?:D1_ERROR: )?UNIQUE constraint failed: decision_share_receipts\.message_id(?:$|:)/,
    );
    expect(singleMessage).not.toMatch(/operation_key/);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(2);
  });
});

describe("#564 AC-4 受付の表を作る migration を、既存の行がある DB に当てる", () => {
  function upgradeDb(): D1Database {
    const db = testEnv.MIGRATION_UPGRADE_DB;
    if (db === undefined)
      throw new Error(
        "テスト専用の空の D1（MIGRATION_UPGRADE_DB）がありません（vitest.config.ts の miniflare.d1Databases）",
      );
    return db;
  }

  async function tablesOf(db: D1Database): Promise<string[]> {
    const { results } = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'",
      )
      .all<{ name: string }>();
    return results.map((r) => r.name);
  }

  async function columnsOf(db: D1Database, table: string): Promise<string[]> {
    const { results } = await db
      .prepare(`PRAGMA table_info("${table}")`)
      .all<{ name: string }>();
    return results.map((r) => r.name);
  }

  /** env.DB の行を、更新前の DB の列だけで写す（外部キーは batch の終わりで確かめる。migration の初期データと重なる行は写さない） */
  async function copyRows(target: D1Database) {
    const statements: D1PreparedStatement[] = [
      target.prepare("PRAGMA defer_foreign_keys = ON"),
    ];
    for (const table of await tablesOf(target)) {
      // FTS5 の仮想の表とその内部の表は写さない（行は messages から作り直せる。ここでは messages の行だけを比べる）
      if (table.startsWith("search_fts")) continue;
      const columns = await columnsOf(target, table);
      const list = columns.map((c) => `"${c}"`).join(", ");
      const { results } = await env.DB.prepare(
        `SELECT ${list} FROM "${table}"`,
      ).all<Record<string, unknown>>();
      for (const row of results)
        statements.push(
          target
            .prepare(
              `INSERT OR IGNORE INTO "${table}" (${list}) VALUES (${columns.map(() => "?").join(", ")})`,
            )
            .bind(...columns.map((c) => row[c] ?? null)),
        );
    }
    await target.batch(statements);
  }

  it("#564 AC-4: 既存の投稿（案件の部屋・通常のチャンネル）がある DB に当てても、messages の行は変わらず、受付は0件", async () => {
    const all = testEnv.TEST_MIGRATIONS;
    const index = all.findIndex((m) =>
      m.queries.some((q) =>
        /create\s+table\s+[`"]?decision_share_receipts[`"]?/i.test(q),
      ),
    );
    expect(index, "受付の表を作る migration").toBeGreaterThanOrEqual(0);
    const before = all.slice(0, index);
    const target = all[index] as D1Migration;
    const db = upgradeDb();
    await applyD1Migrations(db, before);
    expect(await tableExists(db, RECEIPT_TABLE)).toBe(false);

    await seedRoomMessage(cw.open.roomId, cw.w.memberS1.id, 1);
    await seedRoomMessage(cw.open.roomId, cw.w.memberD1.id, 2);
    await seedRoomMessage(cw.normal, cw.w.memberS1.id, 3);
    await copyRows(db);
    const select = "SELECT * FROM messages ORDER BY id";
    const rowsBefore = (await db.prepare(select).all()).results;
    expect(rowsBefore.length).toBeGreaterThanOrEqual(3);

    await applyD1Migrations(db, [...before, target]);

    expect(await tableExists(db, RECEIPT_TABLE)).toBe(true);
    expect((await db.prepare(select).all()).results).toEqual(rowsBefore);
    const receipts = await db
      .prepare(`SELECT COUNT(*) AS n FROM ${RECEIPT_TABLE}`)
      .first<{ n: number }>();
    expect(receipts?.n).toBe(0);
  });
});
