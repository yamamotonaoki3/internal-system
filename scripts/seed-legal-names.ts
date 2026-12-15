// シードの流し込みと本名の暗号化（#524）。アプリは暗号化した値（ADR-0013）しか読めないため、E2E 用のシードが平文で入れた本名を、本番と同じ関数で暗号化する。
// scripts/db-local.ts は読み込むと実行されるため、判定・流し込みをここに切り出してテストできるようにする。
//
// 手元の D1（development・test）だけを対象にする。Miniflare が保存した D1 の SQLite のファイルを、1 つのトランザクションで
// 「シードの取り込み → 平文の本名の読み出し → 暗号化 → 条件付きの書き戻し」まで行い、最後まで成功したときだけ確定する。
// 途中で失敗（鍵・暗号化・SQL）したら全体を取り消すので、平文の本名や中途半端な利用者は残らない。
import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import {
  encryptLegalName,
  isValidPiiKey,
} from "../backend/src/lib/pii-crypto.ts";
import { LocalEnvironmentError, localStatePath } from "./local-env.ts";

/** テスト用の利用者（testuser_・e2euser_）の本名の行。GLOB は大小を区別し、`_` を文字どおりに扱う */
const TEST_USERS_QUERY =
  "SELECT id, legal_name FROM users WHERE login_id GLOB 'e2euser_*' OR login_id GLOB 'testuser_*'";
/** 暗号化済みの本名の接頭辞。平文かどうかの判定は、ここだけで行う（大小を区別する） */
const ENCRYPTED_PREFIX = "v1:";
/** `v1:<iv（12 バイト＝16 文字）>:<暗号文（本名＋タグ 16 バイト）>`（base64url） */
const ENCRYPTED_SHAPE = /^v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{23,}$/;
const SEED_FILE = /^e2e\/seeds\/[A-Za-z0-9_-]+\.sql$/;
const POSTGRES_SETTINGS = [
  "DATABASE_URL",
  "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
];

/** 暗号化は手元の D1 の development・test だけ。追加の引数（Cloudflare 上の DB を指す指定を含む）やほかの環境では、暗号化も流し込みもせず止める */
export function assertLocalSeedEnvironment(
  environment: string | undefined,
  extraOptions: string[],
): void {
  if (environment !== "development" && environment !== "test")
    throw new LocalEnvironmentError(
      "シードの本名の暗号化は development・test の手元の DB だけで行えます。",
    );
  if (extraOptions.length)
    throw new LocalEnvironmentError(
      "シードの流し込みに追加の引数は指定できません。",
    );
}

/** SQLite の最小の操作（node:sqlite の DatabaseSync と同じ形。テストでは実際の SQLite を渡す） */
export type SeedDatabase = {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: (string | number)[]): Record<string, unknown>[];
    run(...params: (string | number)[]): { changes: number | bigint };
  };
  close(): void;
};

export type SeedFileDeps = {
  readFile(file: string): string;
  openDatabase(environment: string): SeedDatabase | Promise<SeedDatabase>;
  /** 本番と同じ暗号化（既定）。テストで差し替えるための口 */
  encrypt?: (plain: string, key: string, aad: string) => Promise<string>;
  /** SELECT の結果の出力先（既定は標準出力） */
  write?: (text: string) => void;
};

/**
 * SQL のファイルを文に分ける（取り込みの契約）。
 * - 分けない `;`：引用符（`'…'`・`"…"`・`` `…` ``。同じ引用符が 2 つ続くものは引用符そのもの）、角括弧の識別子（`[…]`）、行末までのコメント、ブロックのコメントの中
 * - 空の文は捨てる
 * - 対応しない文（トランザクションの制御・ATTACH・トリガー・ほかの PRAGMA）は、取り込みの前に {@link checkStatements} が理由を示して断る
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let i = 0;
  while (i < sql.length) {
    const span = spanAt(sql, i);
    if (span) i = span.end;
    else if (sql[i] === ";") {
      statements.push(sql.slice(start, i));
      i += 1;
      start = i;
    } else i += 1;
  }
  statements.push(sql.slice(start));
  return statements
    .map((statement) => statement.trim())
    .filter((statement) => hasCode(statement));
}

/**
 * 位置 i から始まる、引用符・角括弧・コメントの範囲（終わりの位置と種類）。範囲でなければ null。
 * 引用符は、同じ引用符が 2 つ続くものを引用符そのものとして扱う。閉じていなければ、末尾までを範囲とする。
 */
function spanAt(
  sql: string,
  i: number,
): { end: number; comment: boolean } | null {
  const c = sql[i];
  const until = (terminator: string, from: number, comment: boolean) => {
    const found = sql.indexOf(terminator, from);
    return {
      end: found === -1 ? sql.length : found + terminator.length,
      comment,
    };
  };
  if (c === "'" || c === '"' || c === "`") {
    let j = i + 1;
    while (j < sql.length && !(sql[j] === c && sql[j + 1] !== c))
      j += sql[j] === c ? 2 : 1;
    return { end: Math.min(j + 1, sql.length), comment: false };
  }
  if (c === "[") return until("]", i + 1, false);
  if (c === "-" && sql[i + 1] === "-") return until("\n", i, true);
  if (c === "/" && sql[i + 1] === "*") return until("*/", i + 2, true);
  return null;
}

/**
 * 文からコメント（行末までと、ブロック）を取り除き、空白 1 つに置き換える。引用符・角括弧の中は、分割と同じ規則で、そのまま残す。
 * 文の種類の判定（先頭の語）に使う。トリガーなどの宣言の途中にコメントがあっても、語の並びで判定できる。
 */
function codeOf(statement: string): string {
  let out = "";
  let i = 0;
  while (i < statement.length) {
    const span = spanAt(statement, i);
    if (span) {
      out += span.comment ? " " : statement.slice(i, span.end);
      i = span.end;
    } else {
      out += statement[i];
      i += 1;
    }
  }
  return out.trim();
}

/** コメントだけの断片は文ではない */
function hasCode(statement: string): boolean {
  return codeOf(statement) !== "";
}

const DEFER_FK_PRAGMA =
  /^PRAGMA\s+defer_foreign_keys\s*=\s*(on|off|true|false|0|1)$/i;
const UNSUPPORTED_STATEMENT =
  /^(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|PRAGMA|CREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER)\b/i;

/**
 * 取り込む文を、実行の前にすべて確かめる。トランザクションと外部キーの検査は、書き込みの側が管理する（入力の SQL には渡さない）。
 * - `PRAGMA defer_foreign_keys = …` は、既存の後始末の SQL が書く。意図（途中の参照の遅延）は保たれるので、読み飛ばす（実行しない）
 * - ほかのトランザクションの制御・ATTACH・トリガー・ほかの PRAGMA は、断る（理由に文の種類だけを示し、中身は出さない）
 */
export function checkStatements(
  statements: string[],
): { text: string; skip: boolean }[] {
  return statements.map((text) => {
    const head = codeOf(text);
    if (DEFER_FK_PRAGMA.test(head)) return { text, skip: true };
    const kind = UNSUPPORTED_STATEMENT.exec(head);
    if (kind)
      throw new LocalEnvironmentError(
        `seed-file が扱えない文（${/^CREATE/i.test(kind[1]) ? "CREATE TRIGGER" : kind[1].toUpperCase()}）があります。取り込みは INSERT・UPDATE・DELETE・SELECT などの単純な文だけです。`,
      );
    return { text, skip: false };
  });
}

/** 別の処理が書き込み中のとき、待つ時間（ミリ秒）。E2E は開発サーバーが動いている間にも seed-file を呼ぶ */
const LOCK_WAIT_MS = 10_000;

/** バインディング（Wrangler と同じ決め方の D1）に、目印の表を作る・消す。目印は、ファイルを特定するためだけに使う */
export type MarkerStore = {
  create(table: string, value: string): Promise<void>;
  drop(table: string): Promise<void>;
  /** 後片付け（プロキシの終了など）。成功・失敗のどちらでも、最後に 1 回呼ぶ */
  close?(): Promise<void>;
};

type FsOps = Pick<typeof nodeFs, "readdirSync" | "lstatSync" | "realpathSync">;

export type BoundD1Deps = {
  /** 信頼する基準：作業場所（`.wrangler/state/<環境>` の 3 つ上）。保存先の経路は、ここからリンクを通らずに届くものに限る */
  workspaceRoot: string;
  /** 環境の保存先（`<作業場所>/.wrangler/state/<環境>`） */
  stateRoot: string;
  marker: MarkerStore;
  /** 競合を待つ時間（ミリ秒）。既定は 10 秒 */
  lockWaitMs?: number;
  /** 目印の消去をやり直す間隔（ミリ秒）。既定は 200 */
  retryDelayMs?: number;
  fs?: FsOps;
  openSqlite?: (file: string, timeoutMs: number) => SeedDatabase;
  /** 目印を消せなかったときの知らせ（表の名前だけ） */
  warn?: (text: string) => void;
};

const D1_FILE = /^[0-9a-f]{64}\.sqlite$/;

const openSqliteFile = (file: string, timeoutMs: number): SeedDatabase =>
  new DatabaseSync(file, { timeout: timeoutMs }) as unknown as SeedDatabase;

/**
 * バインディングに対応する、手元の D1 の SQLite のファイルを開く。
 * Miniflare のファイル名の決め方は真似ず、バインディング経由で作った目印の表（乱数の名前・値）が入っているファイルを選ぶ。
 * 候補は保存先の `v3/d1/miniflare-D1DatabaseObject/` の `<64桁の16進>.sqlite` だけ。通常のファイルで、実際のパスが保存先の中にあるものに限る
 * （リンク・保存先の外・無い・目印が無い・目印が複数のときは、書き込む前に止める）。確かめた接続を、そのまま書き込みに使う。
 * 目印の表は、成功・失敗のどちらでも消す。
 */
export async function openBoundD1(
  environment: string,
  deps: BoundD1Deps,
): Promise<SeedDatabase> {
  assertLocalSeedEnvironment(environment, []);
  const fs = deps.fs ?? nodeFs;
  const openSqlite = deps.openSqlite ?? openSqliteFile;
  const warn = deps.warn ?? console.error;
  const notFound = (reason: string) =>
    new LocalEnvironmentError(
      `手元の D1 を特定できません（${reason}）。先に db:migrate（環境 ${environment}）を実行したか確かめてください。`,
    );
  // 目印を作る前に、保存先の経路と候補を確かめる。開く直前にも、同じ確かめをやり直す
  const verifyPaths = (): string[] => {
    const files = verifyStatePaths(fs, deps, environment, notFound);
    if (files.length === 0)
      throw notFound("保存先に D1 のファイルがありません");
    return files;
  };
  verifyPaths();
  const lockWaitMs = deps.lockWaitMs ?? LOCK_WAIT_MS;
  const table = `_seed_target_marker_${randomBytes(8).toString("hex")}`;
  const value = randomBytes(16).toString("hex");
  const handles: { file: string; db: SeedDatabase }[] = [];
  try {
    await createMarker(deps.marker, table, value, lockWaitMs);
    const files = verifyPaths();
    for (const file of files)
      handles.push({ file, db: openSqlite(file, lockWaitMs) });
    const chosen = pickMarked(
      handles.map(({ db }) => db),
      table,
      value,
      notFound,
    );
    // 目印が残ったまま取り込みを成功させない：消せなければ、ここで失敗にする（シードは 1 文も流れない）
    await removeMarker(deps, chosen, table, value);
    for (const { db } of handles) if (db !== chosen) db.close();
    handles.length = 0;
    return chosen;
  } catch (error) {
    // 主の失敗を隠さない。後始末は試みるだけで、消せなければ表の名前だけを知らせる
    await cleanUpAfterFailure(deps, handles, table, value, warn);
    throw error;
  } finally {
    await deps.marker.close?.();
  }
}

/** 目印があるちょうど 1 つの接続を選ぶ。開いた後に、目印がまだあることを確かめ直す */
function pickMarked(
  dbs: SeedDatabase[],
  table: string,
  value: string,
  notFound: (reason: string) => LocalEnvironmentError,
): SeedDatabase {
  const matches = dbs.filter((db) => hasMarker(db, table, value));
  if (matches.length !== 1)
    throw notFound(
      matches.length === 0
        ? "バインディングの D1 が保存先の候補の中にありません"
        : "目印が複数のファイルにあり、決められません",
    );
  if (!hasMarker(matches[0], table, value))
    throw notFound("確かめたあとにファイルが入れ替わりました");
  return matches[0];
}

/** 失敗したときの後始末：目印を消し（自分の目印だけ）、接続を閉じる。消せなければ、表の名前だけを知らせる */
async function cleanUpAfterFailure(
  deps: BoundD1Deps,
  handles: { db: SeedDatabase }[],
  table: string,
  value: string,
  warn: (text: string) => void,
): Promise<void> {
  await dropViaBinding(deps, table);
  let remaining = false;
  for (const { db } of handles) {
    try {
      if (hasMarkerTable(db, table) && hasMarker(db, table, value))
        db.exec(`DROP TABLE ${table}`);
    } catch {
      // 下で、残っているかを確かめて知らせる
    }
    remaining = remaining || hasMarkerTable(db, table);
    db.close();
  }
  if (remaining)
    warn(
      `目印の表を消せませんでした：${table}（手元の D1 から手で消してください）`,
    );
}

/** 保存先の経路が、作業場所の `.wrangler/state/<環境>` から、リンク（ジャンクションを含む）を通らずに届くことを確かめ、候補のファイルを返す */
function verifyStatePaths(
  fs: FsOps,
  deps: BoundD1Deps,
  environment: string,
  notFound: (reason: string) => LocalEnvironmentError,
): string[] {
  const chain = [".wrangler", "state", environment];
  const expected = path.join(deps.workspaceRoot, ...chain);
  if (path.resolve(deps.stateRoot) !== path.resolve(expected))
    throw notFound("保存先が作業場所の .wrangler/state/<環境> ではありません");
  const inner = ["v3", "d1", "miniflare-D1DatabaseObject"];
  let current = deps.workspaceRoot;
  for (const part of [...chain, ...inner]) {
    current = path.join(current, part);
    let stat: ReturnType<FsOps["lstatSync"]>;
    try {
      stat = fs.lstatSync(current);
    } catch {
      // 保存先が無い＝まだ migration をしていない
      throw notFound("保存先がありません");
    }
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw notFound("保存先の経路にリンクまたはフォルダでないものがあります");
  }
  const dir = current;
  const realDir = fs.realpathSync(dir);
  const realExpected = path.join(
    fs.realpathSync(deps.workspaceRoot),
    ...chain,
    ...inner,
  );
  if (!samePath(realDir, realExpected))
    throw notFound("保存先の実際のパスが作業場所の外です");
  return fs
    .readdirSync(dir)
    .filter((name) => D1_FILE.test(name))
    .map((name) => {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (
        stat.isSymbolicLink() ||
        !stat.isFile() ||
        !samePath(path.dirname(fs.realpathSync(file)), realDir)
      )
        throw notFound(
          "D1 のファイルが通常のファイルでない、または保存先の外です",
        );
      return file;
    });
}

/** パスの比較。Windows は大小を区別しない */
function samePath(a: string, b: string): boolean {
  const norm = (p: string) =>
    process.platform === "win32"
      ? path.resolve(p).toLowerCase()
      : path.resolve(p);
  return norm(a) === norm(b);
}

const BUSY = /locked|busy/i;

function busyError(): LocalEnvironmentError {
  return new LocalEnvironmentError(
    "手元の D1 が別の処理（開発サーバーなど）に使われていて、待っても書き込めませんでした。少し待ってから流し直してください（DB の値は表示しません）。",
  );
}

/** 目印の作成。DB のロックの競合（エラー・待ち切れ）は、書き込みと同じ理由で止める */
async function createMarker(
  marker: MarkerStore,
  table: string,
  value: string,
  lockWaitMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      marker.create(table, value),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(busyError()), lockWaitMs);
      }),
    ]);
  } catch (error) {
    if (error instanceof Error && BUSY.test(error.message)) throw busyError();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 目印の表を消す。バインディング経由を数回やり直し、それでも残っていれば、確かめた接続で（自分の目印だと確かめてから）消す。
 * 最後まで消せなければ、表の名前だけを示して失敗にする。
 */
async function removeMarker(
  deps: BoundD1Deps,
  db: SeedDatabase,
  table: string,
  value: string,
): Promise<void> {
  await dropViaBinding(deps, table);
  if (hasMarkerTable(db, table) && hasMarker(db, table, value)) {
    try {
      db.exec(`DROP TABLE ${table}`);
    } catch {
      // 下で、まだ残っているかを確かめて、失敗にする
    }
  }
  if (hasMarkerTable(db, table))
    throw new LocalEnvironmentError(
      `目印の表を消せませんでした：${table}。取り込みは行っていません。手元の D1 から手で消してください。`,
    );
}

/** バインディング経由で目印を消す。一時的な失敗に備えて数回やり直す（成功したかは、呼び出し側が接続で確かめる） */
async function dropViaBinding(deps: BoundD1Deps, table: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await deps.marker.drop(table);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, deps.retryDelayMs ?? 200));
    }
  }
}

function hasMarkerTable(db: SeedDatabase, table: string): boolean {
  if (!MARKER_TABLE.test(table)) return false;
  return (
    db
      .prepare(
        "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .all(table).length > 0
  );
}

const MARKER_TABLE = /^_seed_target_marker_[0-9a-f]{16}$/;

/** 表の名前は SQL に埋め込むので、自分で作った形だけを通す */
function assertMarkerTable(table: string): void {
  if (!MARKER_TABLE.test(table))
    throw new Error("目印の表の名前の形が不正です。");
}

function hasMarker(db: SeedDatabase, table: string, value: string): boolean {
  if (!hasMarkerTable(db, table)) return false;
  return db
    .prepare(`SELECT v FROM ${table}`)
    .all()
    .some((row) => row.v === value);
}

/** バインディング（Wrangler の getPlatformProxy。reindex と同じ保存先）で、目印の表を作る・消す。消すときに、プロキシも後片付けする */
export function proxyMarkerStore(environment: string): MarkerStore {
  let proxy:
    Awaited<ReturnType<typeof import("wrangler").getPlatformProxy>> | undefined;
  return {
    async create(table, value) {
      assertMarkerTable(table);
      const { getPlatformProxy } = await import("wrangler");
      proxy = await getPlatformProxy<{ DB: D1Database }>({
        persist: {
          path: `${localStatePath(environment as "development" | "test")}/v3`,
        },
        // 値は db-local.ts が読み込み済み。ここでは .env 系を読まない
        envFiles: [],
        remoteBindings: false,
      });
      const db = (proxy.env as { DB: D1Database }).DB;
      await db.prepare(`CREATE TABLE ${table} (v TEXT NOT NULL)`).run();
      await db.prepare(`INSERT INTO ${table} (v) VALUES (?)`).bind(value).run();
    },
    async drop(table) {
      assertMarkerTable(table);
      if (proxy)
        await (proxy.env as { DB: D1Database }).DB.prepare(
          `DROP TABLE IF EXISTS ${table}`,
        ).run();
    },
    async close() {
      const current = proxy;
      proxy = undefined;
      await current?.dispose();
    },
  };
}

/**
 * `node scripts/db-local.ts <環境> seed-file <e2e/seeds/…sql>` の本体。
 * 入口で、環境・引数・ファイル名・接続先の種類（D1 以外は拒否）・鍵を確かめてから、DB を開く。
 */
export async function runSeedFile(
  input: {
    environment: string | undefined;
    options: string[];
    values: Record<string, string | undefined>;
  },
  deps: SeedFileDeps,
): Promise<void> {
  const { environment, file, key } = validateSeedRequest(input);
  // 実行の前に、すべての文を確かめる（扱えない文があれば、DB を開く前に止める）
  const statements = checkStatements(splitSqlStatements(deps.readFile(file)));
  const encrypt = deps.encrypt ?? encryptLegalName;
  const write = deps.write ?? console.log;
  const db = await deps.openDatabase(environment);
  try {
    beginExclusive(db);
    try {
      const { selected, count } = await applyInTransaction(
        db,
        statements,
        key,
        encrypt,
      );
      db.exec("COMMIT");
      if (selected.length > 0) write(JSON.stringify(selected, null, 2));
      if (count > 0)
        console.log(
          `テスト用の利用者の本名を暗号化しました：${String(count)}件`,
        );
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

/** 入口の確かめ：環境・引数・ファイル名・接続先の種類（D1 以外は拒否）・鍵。DB もファイルも開く前に行う */
function validateSeedRequest(input: {
  environment: string | undefined;
  options: string[];
  values: Record<string, string | undefined>;
}): { environment: string; file: string; key: string } {
  const { environment, options, values } = input;
  assertLocalSeedEnvironment(environment, options.slice(1));
  const file = options[0] ?? "";
  if (options.length !== 1 || !SEED_FILE.test(file))
    throw new LocalEnvironmentError(
      "seed-file は e2e/seeds/ の下の SQL ファイルを1つだけ指定できます。",
    );
  if (POSTGRES_SETTINGS.some((name) => values[name]))
    throw new LocalEnvironmentError(
      "seed-file は手元の D1 だけに流せます（PostgreSQL の接続の設定がある環境には流しません）。",
    );
  const key = values.PII_ENCRYPTION_KEY;
  if (key === undefined || !isValidPiiKey(key))
    throw new LocalEnvironmentError(
      `PII_ENCRYPTION_KEY を .env.${environment} に設定してください（値は表示しません）。`,
    );
  return { environment: environment as string, file, key };
}

/** 書き込みの権利を取る。別の処理が書き込み中なら、決めた時間だけ待ち、だめなら DB の値を含めずに理由を示す */
function beginExclusive(db: SeedDatabase): void {
  try {
    db.exec("BEGIN IMMEDIATE");
  } catch (error) {
    if (/locked|busy/i.test(error instanceof Error ? error.message : ""))
      throw new LocalEnvironmentError(
        "手元の D1 が別の処理（開発サーバーなど）に使われていて、待っても書き込めませんでした。少し待ってから流し直してください（DB の値は表示しません）。",
      );
    throw error;
  }
}

/**
 * トランザクションの中の処理（確定は呼び出し側）。トランザクションと外部キーの検査は、ここで管理する。
 * 外部キーは確定のときに確かめる（入力の SQL の同じ設定は読み飛ばす）。取り込みで増えた不整合があれば失敗にする
 * （前からある不整合は無関係なので止めない）。SELECT の結果（後始末の SQL の残数など）は、Wrangler の出力と同じ JSON の形で返す。
 */
async function applyInTransaction(
  db: SeedDatabase,
  statements: { text: string; skip: boolean }[],
  key: string,
  encrypt: NonNullable<SeedFileDeps["encrypt"]>,
): Promise<{
  selected: { results: Record<string, unknown>[]; success: true }[];
  count: number;
}> {
  db.exec("PRAGMA defer_foreign_keys = ON");
  const before = foreignKeyViolations(db);
  const selected: { results: Record<string, unknown>[]; success: true }[] = [];
  for (const { text, skip } of statements) {
    if (skip) continue;
    if (/^(SELECT|WITH)\b/i.test(codeOf(text)))
      selected.push({ results: db.prepare(text).all(), success: true });
    else db.exec(text);
  }
  const count = await encryptSeededLegalNames(db, key, encrypt);
  if ([...foreignKeyViolations(db)].some((row) => !before.has(row)))
    throw new LocalEnvironmentError(
      "シードの取り込みで、未解決の外部キーの参照が残ります。全体を取り消しました（値は表示しません）。",
    );
  return { selected, count };
}

const quoteIdentifier = (name: string): string =>
  `"${name.replace(/"/g, '""')}"`;

/**
 * 外部キーの不整合を、比べられる文字列の集合にする。子の行の識別（表・rowid）、親の表・何番目の外部キーか、
 * 外部キーの列の現在の値の組まで含める（同じ子の行・同じ制約で参照の先だけが変わったものを、別の不整合として見分ける）。
 * 行を識別できない（rowid が無い＝WITHOUT ROWID の）表の不整合は、まとめて畳まず、断る。
 */
function foreignKeyViolations(db: SeedDatabase): Set<string> {
  const keys = new Set<string>();
  const lists = new Map<string, Record<string, unknown>[]>();
  for (const row of db.prepare("PRAGMA foreign_key_check").all()) {
    const table = String(row.table);
    if (row.rowid === null || row.rowid === undefined)
      throw new LocalEnvironmentError(
        `行を識別できない表（${table}。WITHOUT ROWID の表）に外部キーの不整合があります。取り込みは扱えません。`,
      );
    let list = lists.get(table);
    if (list === undefined) {
      list = db
        .prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`)
        .all();
      lists.set(table, list);
    }
    const columns = list
      .filter((item) => item.id === row.fkid)
      .sort((a, b) => Number(a.seq) - Number(b.seq))
      .map((item) => quoteIdentifier(String(item.from)));
    const values = db
      .prepare(
        `SELECT ${columns.join(", ")} FROM ${quoteIdentifier(table)} WHERE rowid = ?`,
      )
      .all(Number(row.rowid));
    keys.add(
      JSON.stringify([
        table,
        row.rowid,
        row.parent,
        row.fkid,
        values.map((value) => Object.values(value)),
      ]),
    );
  }
  return keys;
}

/** 平文の本名を暗号化して書き戻す。書き戻しは、読んだ時点の値を条件にする（別の処理が先に更新していたら失敗） */
async function encryptSeededLegalNames(
  db: SeedDatabase,
  key: string,
  encrypt: NonNullable<SeedFileDeps["encrypt"]>,
): Promise<number> {
  const plainRows: { id: string; legalName: string }[] = [];
  for (const row of db.prepare(TEST_USERS_QUERY).all()) {
    const id = String(row.id);
    const legalName = String(row.legal_name);
    if (legalName.startsWith(ENCRYPTED_PREFIX)) {
      // 暗号化済みの行は触らない。ただし、暗号の形でないものを成功として扱わない
      if (!ENCRYPTED_SHAPE.test(legalName))
        throw new LocalEnvironmentError(
          "v1: で始まるが暗号の形でない本名の行があります（値は表示しません）。",
        );
      continue;
    }
    if (!/^[A-Za-z0-9]+$/.test(id))
      throw new Error("利用者IDの形式が不正です。");
    plainRows.push({ id, legalName });
  }
  const update = db.prepare(
    "UPDATE users SET legal_name = ? WHERE id = ? AND legal_name = ? AND legal_name NOT GLOB 'v1:*'",
  );
  for (const { id, legalName } of plainRows) {
    const encrypted = await encrypt(legalName, key, id);
    if (Number(update.run(encrypted, id, legalName).changes) !== 1)
      throw new LocalEnvironmentError(
        "本名の書き戻しの前に、行が別の処理で更新されました。流し直してください。",
      );
  }
  return plainRows.length;
}

/** 実際の入口が使う依存（ファイルの読み込みと、手元の D1 を開く操作） */
export const localSeedDeps: SeedFileDeps = {
  readFile: (file) => readFileSync(file, "utf8"),
  openDatabase: (environment) =>
    openBoundD1(environment, {
      workspaceRoot: process.cwd(),
      stateRoot: localStatePath(environment as "development" | "test"),
      marker: proxyMarkerStore(environment),
    }),
};
