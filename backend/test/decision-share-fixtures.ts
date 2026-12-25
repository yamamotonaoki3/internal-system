// #564 決定共有の1操作1件の試験で使う、D1 の観測と差し込み、受付の件数、架空の違反の作り方。
// 実装の内部の関数名に依存しないよう、アプリ入口（apiRequest）に渡す D1 のバインディングを包み、
// SQL の文の中身（表の名前）で「保存の batch」「受付の読み取り」「受付の挿入」を見分ける（投稿の挿入 → ガード → 受付の挿入 → 受付のガード → 索引の順の batch を想定）。
// 表の名前（decision_share_receipts）は設計の案に合わせた仮の名前。実装で名前が変わったら、ここだけを直す。
// データは架空（testuser_・[UNIT_TEST]・@example.com）。接続先は vitest-pool-workers の一時 D1 だけ。
import { env } from "cloudflare:workers";

export const RECEIPT_TABLE = "decision_share_receipts";

const INSERT_MESSAGE = /insert\s+into\s+"?messages"?\s*\(/i;
const INSERT_RECEIPT = /insert\s+into\s+"?decision_share_receipts"?/i;
const WRITE = /^\s*(?:insert|update|delete|replace)\b/i;
const RECEIPT = /decision_share_receipts/i;

/** 保存の batch（投稿の挿入を含む batch） */
export const isSaveBatch = (sqls: readonly string[]) =>
  sqls.some((text) => INSERT_MESSAGE.test(text));
/** 受付の挿入の文 */
export const isReceiptInsert = (text: string) => INSERT_RECEIPT.test(text);
/** 受付の読み取り（batch の外で1文で実行される、受付の表を読む文。要求先の資格と受付を1つの SQL で読む想定） */
export const isReceiptRead = (text: string) =>
  RECEIPT.test(text) && !WRITE.test(text);

export type BatchContext = {
  sqls: string[];
  /** 包んだ D1 の元の statement の一覧（差し替えに使う） */
  statements: D1PreparedStatement[];
  /** 元の D1（包んでいない）で batch を実行する */
  run: (statements?: D1PreparedStatement[]) => Promise<D1Result[]>;
  /** 元の D1（差し替えの文を作るため） */
  raw: D1Database;
};

export type D1Hooks = {
  /** batch の外の1文の実行の直前・直後 */
  beforeQuery?: (sql: string) => Promise<void> | void;
  afterQuery?: (sql: string) => Promise<void> | void;
  /** batch の実行。指定しなければそのまま実行する */
  batch?: (context: BatchContext) => Promise<D1Result[]>;
  /**
   * batch の外の1文が返した行を、アプリへ渡す前に差し替える（D1 から行が届く境界だけ）。
   * 対象は行をオブジェクトで返す all()・first()（列名を指定しない形）。raw() の配列の行は差し替えない
   * （差し替えが効いたかは、呼んだ回数を試験の側で数えて確かめる）
   */
  mapRow?: (sql: string, row: Record<string, unknown>) => unknown;
};

const EXECUTE = new Set(["first", "all", "raw", "run"]);

function mapRows(
  hooks: D1Hooks,
  text: string,
  method: string,
  args: unknown[],
  result: unknown,
): unknown {
  const map = hooks.mapRow;
  if (map === undefined) return result;
  if (method === "first")
    return args.length === 0 && result !== null && typeof result === "object"
      ? map(text, result as Record<string, unknown>)
      : result;
  if (method !== "all") return result;
  const all = result as D1Result<Record<string, unknown>>;
  return { ...all, results: all.results.map((row) => map(text, row)) };
}

/** SQL の中身で実行を観測・差し込みできる D1 を作る（元の D1 の動作は変えない） */
export function observedD1(hooks: D1Hooks, db: D1Database = env.DB) {
  const realOf = new WeakMap<object, D1PreparedStatement>();
  const sqlOf = new WeakMap<object, string>();

  function wrap(real: D1PreparedStatement, text: string): D1PreparedStatement {
    const proxy = new Proxy(real, {
      get(target, key) {
        if (key === "bind")
          return (...values: unknown[]) => wrap(target.bind(...values), text);
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (typeof key === "string" && EXECUTE.has(key))
          return async (...args: unknown[]) => {
            await hooks.beforeQuery?.(text);
            const result: unknown = await (
              value as (...a: unknown[]) => Promise<unknown>
            ).apply(target, args);
            await hooks.afterQuery?.(text);
            return mapRows(hooks, text, key, args, result);
          };
        return (value as (...a: unknown[]) => unknown).bind(target);
      },
    });
    realOf.set(proxy, real);
    sqlOf.set(proxy, text);
    return proxy;
  }

  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare")
        return (query: string) => wrap(target.prepare(query), query);
      if (key === "batch")
        return (statements: D1PreparedStatement[]) => {
          const reals = statements.map((s) => realOf.get(s) ?? s);
          const sqls = statements.map((s) => sqlOf.get(s) ?? "");
          const run = (list: D1PreparedStatement[] = reals) =>
            target.batch(list);
          if (hooks.batch === undefined) return run();
          return hooks.batch({ sqls, statements: reals, run, raw: target });
        };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

/**
 * 2つの要求の保存の batch を、両方が到着する（または片方が保存に来ずに終わる）まで止める柵。
 * 両方の要求が受付の読み取りを終えるまで待たせてから保存へ進める。
 * 到着した順に、元の D1 で1つずつ実行する（D1 は文を直列に実行する）。
 */
export function saveBarrier(expected: number, timeoutMs = 5_000) {
  let arrived = 0;
  let finishedWithout = 0;
  let timedOut = false;
  let release: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    release();
  }, timeoutMs);
  const check = () => {
    if (arrived + finishedWithout >= expected) {
      clearTimeout(timer);
      release();
    }
  };
  return {
    /** 1つの要求の分の D1 の差し込みと、要求が終わったときに呼ぶ finish（保存に来ずに終わった要求で柵が止まり続けないように） */
    participant(events: string[]) {
      let mine = false;
      const hooks: D1Hooks = {
        afterQuery: (text) => {
          if (isReceiptRead(text)) events.push("read");
        },
        batch: async (context) => {
          if (!isSaveBatch(context.sqls) || mine) return context.run();
          mine = true;
          arrived += 1;
          events.push("arrive");
          check();
          await opened;
          events.push("save");
          return context.run();
        },
      };
      return {
        hooks,
        finish() {
          if (!mine) {
            finishedWithout += 1;
            check();
          }
        },
      };
    },
    get timedOut() {
      return timedOut;
    },
    dispose() {
      clearTimeout(timer);
      release();
    },
  };
}

/** 受付の行の数（送信者ごと）。表が無い（修正前）ときは D1 の誤りがそのまま上がる */
export async function receiptCountOf(senderId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ${RECEIPT_TABLE} WHERE sender_id = ?`,
  )
    .bind(senderId)
    .first<{ n: number }>();
  if (row === null) throw new Error("受付の件数を読めませんでした");
  return row.n;
}

/** 部屋の通知の行の数 */
export async function notificationCountIn(roomId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM notifications WHERE room_id = ?",
  )
    .bind(roomId)
    .first<{ n: number }>();
  if (row === null) throw new Error("通知の件数を読めませんでした");
  return row.n;
}

/** 部屋のメッセージの写し（検索の索引の対応の表）の数 */
export async function indexedMessageCountIn(roomId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM search_documents WHERE kind = 'message' AND ref_id IN (SELECT id FROM messages WHERE room_id = ?)",
  )
    .bind(roomId)
    .first<{ n: number }>();
  if (row === null) throw new Error("索引の件数を読めませんでした");
  return row.n;
}

/** 検索の索引の全体の行数（孤立した行の確認） */
export async function searchDocumentTotal(): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM search_documents",
  ).first<{ n: number }>();
  if (row === null) throw new Error("索引の件数を読めませんでした");
  return row.n;
}

/** 部屋のメンションの行の数 */
export async function mentionCountIn(roomId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM message_mentions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)",
  )
    .bind(roomId)
    .first<{ n: number }>();
  if (row === null) throw new Error("メンションの件数を読めませんでした");
  return row.n;
}

/** 原因のつながりのすべての文の、表の名前を置き換える（構造・前置き・後置きは D1 の実物のまま） */
function renameInChain(error: unknown, from: string, to: string): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    current.message = current.message.replaceAll(from, to);
    current = current.cause;
  }
  return error;
}

/**
 * 受付の表の一意の違反を、D1 の実物で作る（前提確認と同じ形の架空の表で違反させ、表の名前だけを受付の表に置き換える）。
 * composite：複合（sender_id, operation_key）、single：単独（message_id）
 */
export async function receiptViolation(
  kind: "composite" | "single",
): Promise<unknown> {
  const table = "t564_violation_probe";
  const posts = "t564_violation_posts";
  await env.DB.batch([
    env.DB.prepare(`DROP TABLE IF EXISTS ${table}`),
    env.DB.prepare(`DROP TABLE IF EXISTS ${posts}`),
    env.DB.prepare(`CREATE TABLE ${posts} (id TEXT PRIMARY KEY NOT NULL)`),
    env.DB.prepare(
      `CREATE TABLE ${table} (sender_id TEXT NOT NULL, operation_key TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE, PRIMARY KEY (sender_id, operation_key))`,
    ),
    env.DB.prepare(
      `INSERT INTO ${table} (sender_id, operation_key, message_id) VALUES ('s', 'k', 'm')`,
    ),
  ]);
  try {
    await env.DB.prepare(
      kind === "composite"
        ? `INSERT INTO ${table} (sender_id, operation_key, message_id) VALUES ('s', 'k', 'm2')`
        : `INSERT INTO ${table} (sender_id, operation_key, message_id) VALUES ('s', 'k2', 'm')`,
    ).run();
  } catch (error) {
    return renameInChain(error, table, RECEIPT_TABLE);
  } finally {
    await env.DB.batch([
      env.DB.prepare(`DROP TABLE IF EXISTS ${table}`),
      env.DB.prepare(`DROP TABLE IF EXISTS ${posts}`),
    ]);
  }
  throw new Error("受付の違反を作れませんでした");
}

/** messages の主キーの衝突を、D1 の実物で作る（既存の行と同じ ID を入れる。行は増えない） */
export async function messageIdCollision(existingId: string): Promise<unknown> {
  try {
    await env.DB.prepare(
      "INSERT INTO messages SELECT * FROM messages WHERE id = ?",
    )
      .bind(existingId)
      .run();
  } catch (error) {
    return error;
  }
  throw new Error("主キーの衝突を作れませんでした");
}

/** 案件の部屋を物理的に消す（保存の直前に部屋の行が無くなった状態を作る） */
export async function purgeCaseRoom(
  db: D1Database,
  caseId: string,
  roomId: string,
) {
  await db.batch([
    db.prepare("DELETE FROM read_positions WHERE room_id = ?").bind(roomId),
    db.prepare("DELETE FROM notifications WHERE room_id = ?").bind(roomId),
    db.prepare("DELETE FROM channel_members WHERE channel_id = ?").bind(roomId),
    db.prepare("DELETE FROM case_departments WHERE case_id = ?").bind(caseId),
    db.prepare("DELETE FROM cases WHERE id = ?").bind(caseId),
    db.prepare("DELETE FROM channels WHERE room_id = ?").bind(roomId),
    db.prepare("DELETE FROM rooms WHERE id = ?").bind(roomId),
  ]);
}
