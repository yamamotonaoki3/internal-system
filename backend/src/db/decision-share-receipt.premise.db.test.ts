// #564 前提確認（製品のコードを通さない）：決定共有の受付の保存が頼る D1 の性質を、
// この試験の中だけで作る架空の表（t564_ の接頭辞。vitest-pool-workers の隔離された一時 D1）で確かめる。
// 受付の表は実装の前には無いため、同じ形の架空の表を使う。製品を通す失敗試験は routes/messages.decision-share-once.test.ts ほかにあり、
// この前提確認とは別に数える（ここが通っても修正済みの意味ではない）。
// 確かめること：
//   複合の一意（主キー sender_id, operation_key）の違反の文の形。単独の一意（message_id）の違反と文で区別できる
//   drizzle の batch を通しても、原因をたどれば同じ文に届く（change-request.repository.ts の translateError と同じたどり方）
//   INSERT … SELECT（または DELETE）が0件のとき、直後の UPDATE の SET の中の changes() が 0 になり、NOT NULL の違反で batch 全体が取り消される
//   INSERT … SELECT が1件のとき、同じガードは通り、両方の行が残る
//   投稿の行が無いとき（部屋の消失）、ガードの UPDATE は0行の更新で失敗しない（受付の孤立も作らない）
//   実在の表 messages の主キーの衝突と、sender_display_name の NOT NULL の違反の文の形（受付の違反と取り違えない）
// データは架空（[UNIT_TEST]。架空の表は試験ごとに作り、最後に消す）。
import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupCaseRoomWorld,
  messageCountIn,
  seedRoomMessage,
  setupCaseRoomWorld,
} from "../../test/case-room-fixtures";

const RECEIPTS = "t564_receipts";
const POSTS = "t564_posts";

/** 原因を最大5段たどり、文の一覧を返す（Repository の見分けと同じ深さ） */
function messagesOf(error: unknown): string[] {
  const found: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    found.push(current.message);
    current = current.cause;
  }
  return found;
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("失敗するはずの文が成功しました");
}

async function createTables() {
  await env.DB.batch([
    env.DB.prepare(
      `CREATE TABLE ${POSTS} (id TEXT PRIMARY KEY NOT NULL, room_id TEXT NOT NULL, sender_id TEXT NOT NULL, sender_display_name TEXT NOT NULL)`,
    ),
    env.DB.prepare(
      `CREATE TABLE ${RECEIPTS} (sender_id TEXT NOT NULL, operation_key TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE REFERENCES ${POSTS}(id) ON DELETE CASCADE, body_digest TEXT NOT NULL, PRIMARY KEY (sender_id, operation_key))`,
    ),
  ]);
}

async function countOf(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{
    n: number;
  }>();
  if (row === null) throw new Error(`${table} の件数を読めませんでした`);
  return row.n;
}

const insertPost = (id: string) =>
  env.DB.prepare(
    `INSERT INTO ${POSTS} (id, room_id, sender_id, sender_display_name) VALUES (?, 'room-564', 'sender-564', '[UNIT_TEST]テスト太郎')`,
  ).bind(id);

/** 投稿の行があるときだけ受付を書く */
const insertReceiptFrom = (messageId: string, key: string) =>
  env.DB.prepare(
    `INSERT INTO ${RECEIPTS} (sender_id, operation_key, message_id, body_digest)
     SELECT m.sender_id, ?, m.id, 'digest-564' FROM ${POSTS} m WHERE m.id = ? AND m.room_id = 'room-564' AND m.sender_id = 'sender-564'`,
  ).bind(key, messageId);

/** 直前の受付の挿入が1件でなければ NOT NULL の違反で batch 全体を取り消す */
const receiptGuard = (messageId: string) =>
  env.DB.prepare(
    `UPDATE ${POSTS} SET sender_display_name = CASE WHEN changes() = 1 THEN sender_display_name ELSE NULL END
     WHERE id = ? AND room_id = 'room-564' AND sender_id = 'sender-564'`,
  ).bind(messageId);

afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DROP TABLE IF EXISTS ${RECEIPTS}`),
    env.DB.prepare(`DROP TABLE IF EXISTS ${POSTS}`),
  ]);
});

describe("#564 AC-1 前提：受付の一意の違反の文の形（架空の表）", () => {
  it("#564 AC-1 前提: 複合の一意（sender_id, operation_key）の違反は、表と両方の列の名前を並べた文になる", async () => {
    await createTables();
    await env.DB.batch([
      insertPost("m-1"),
      insertPost("m-2"),
      insertReceiptFrom("m-1", "key-1"),
    ]);
    const error = await errorOf(() =>
      env.DB.batch([insertReceiptFrom("m-2", "key-1")]),
    );
    expect(messagesOf(error)[0]).toMatch(
      /^(?:D1_ERROR: )?UNIQUE constraint failed: t564_receipts\.sender_id, t564_receipts\.operation_key(?:$|:)/,
    );
    expect(await countOf(RECEIPTS)).toBe(1);
  });

  it("#564 AC-1 前提: 単独の一意（message_id）の違反は、列が1つの文になり、複合の文の形に当たらない", async () => {
    await createTables();
    await env.DB.batch([insertPost("m-1"), insertReceiptFrom("m-1", "key-1")]);
    const error = await errorOf(() =>
      env.DB.batch([insertReceiptFrom("m-1", "key-2")]),
    );
    const [first] = messagesOf(error);
    expect(first).toMatch(
      /^(?:D1_ERROR: )?UNIQUE constraint failed: t564_receipts\.message_id(?:$|:)/,
    );
    expect(first).not.toMatch(
      /t564_receipts\.sender_id, t564_receipts\.operation_key/,
    );
  });

  it("#564 AC-1 前提: drizzle の batch を通しても、原因を5段以内たどると複合の違反の文に届く", async () => {
    await createTables();
    await env.DB.batch([
      insertPost("m-1"),
      insertPost("m-2"),
      insertReceiptFrom("m-1", "key-1"),
    ]);
    const db = drizzle(env.DB);
    const error = await errorOf(() =>
      db.batch([
        db.run(
          sql.raw(
            `INSERT INTO ${RECEIPTS} (sender_id, operation_key, message_id, body_digest) VALUES ('sender-564', 'key-1', 'm-2', 'digest-564')`,
          ),
        ),
      ]),
    );
    expect(
      messagesOf(error).some((message) =>
        /^(?:D1_ERROR: )?UNIQUE constraint failed: t564_receipts\.sender_id, t564_receipts\.operation_key(?:$|:)/.test(
          message,
        ),
      ),
    ).toBe(true);
  });
});

describe("#564 AC-1 前提：受付のガード（changes()）と batch の取り消し（架空の表）", () => {
  it("#564 AC-1 前提: 受付の INSERT … SELECT が0件なら、直後のガードが NOT NULL の違反で失敗し、投稿の行も残らない", async () => {
    await createTables();
    const error = await errorOf(() =>
      env.DB.batch([
        insertPost("m-1"),
        // 投稿の行と一致しない ID で受付を書こうとする（投稿1・受付0 を強制する）
        insertReceiptFrom("m-x", "key-1"),
        receiptGuard("m-1"),
      ]),
    );
    expect(messagesOf(error)[0]).toMatch(
      /^(?:D1_ERROR: )?NOT NULL constraint failed: t564_posts\.sender_display_name(?:$|:)/,
    );
    expect(await countOf(POSTS)).toBe(0);
    expect(await countOf(RECEIPTS)).toBe(0);
  });

  it("#564 AC-1 前提: 0件の DELETE の直後でも changes() は 0 で、同じガードが失敗する（製品の試験で受付の挿入を差し替えるときの前提）", async () => {
    await createTables();
    const error = await errorOf(() =>
      env.DB.batch([
        insertPost("m-1"),
        env.DB.prepare(`DELETE FROM ${RECEIPTS} WHERE 0`),
        receiptGuard("m-1"),
      ]),
    );
    expect(messagesOf(error)[0]).toMatch(
      /NOT NULL constraint failed: t564_posts\.sender_display_name/,
    );
    expect(await countOf(POSTS)).toBe(0);
  });

  it("#564 AC-1 前提: 受付の INSERT … SELECT が1件なら、ガードは通り、投稿1・受付1が残る（表示名は変わらない）", async () => {
    await createTables();
    await env.DB.batch([
      insertPost("m-1"),
      insertReceiptFrom("m-1", "key-1"),
      receiptGuard("m-1"),
    ]);
    expect(await countOf(POSTS)).toBe(1);
    expect(await countOf(RECEIPTS)).toBe(1);
    const row = await env.DB.prepare(
      `SELECT sender_display_name AS name FROM ${POSTS} WHERE id = 'm-1'`,
    ).first<{ name: string }>();
    expect(row?.name).toBe("[UNIT_TEST]テスト太郎");
  });

  it("#564 AC-1 前提: 投稿の行が無いとき（部屋の消失で投稿が0件）、受付は0件で、ガードは0行の更新で失敗しない", async () => {
    await createTables();
    const results = await env.DB.batch([
      insertReceiptFrom("m-1", "key-1"),
      receiptGuard("m-1"),
    ]);
    expect(results.map((result) => result.meta.changes)).toEqual([0, 0]);
    expect(await countOf(POSTS)).toBe(0);
    expect(await countOf(RECEIPTS)).toBe(0);
  });
});

describe("#564 AC-1 前提：受付の違反と取り違えない、実在の messages の違反の文の形（架空の世界の1件）", () => {
  afterEach(async () => {
    await cleanupCaseRoomWorld();
  });

  it("#564 AC-1 前提: messages の主キーの衝突と sender_display_name の NOT NULL の違反は、それぞれ別の文で、受付の複合の文に当たらない", async () => {
    const cw = await setupCaseRoomWorld(5640);
    const id = await seedRoomMessage(cw.open.roomId, cw.w.memberS1.id, 1);
    const collision = await errorOf(() =>
      env.DB.batch([
        env.DB.prepare(
          "INSERT INTO messages SELECT * FROM messages WHERE id = ?",
        ).bind(id),
      ]),
    );
    const nullName = await errorOf(() =>
      env.DB.batch([
        env.DB.prepare(
          "UPDATE messages SET sender_display_name = NULL WHERE id = ?",
        ).bind(id),
      ]),
    );
    const [collisionMessage] = messagesOf(collision);
    const [nullNameMessage] = messagesOf(nullName);
    expect(collisionMessage).toMatch(
      /^(?:D1_ERROR: )?UNIQUE constraint failed: messages\.id(?:$|:)/,
    );
    expect(nullNameMessage).toMatch(
      /^(?:D1_ERROR: )?NOT NULL constraint failed: messages\.sender_display_name(?:$|:)/,
    );
    for (const message of [collisionMessage, nullNameMessage])
      expect(message).not.toMatch(/decision_share_receipts/);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });
});
