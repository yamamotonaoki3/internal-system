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
    all(...params: string[]): Record<string, unknown>[];
    run(...params: string[]): { changes: number | bigint };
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
  const skipTo = (terminator: string, from: number): number => {
    const end = sql.indexOf(terminator, from);
    return end === -1 ? sql.length : end + terminator.length;
  };
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === "`") {
      // 引用符の中。同じ引用符が 2 つ続くものは、引用符そのもの
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === c) {
          if (sql[j + 1] === c) j += 2;
          else break;
        } else j += 1;
      }
      i = j + 1;
    } else if (c === "[") i = skipTo("]", i + 1);
    else if (c === "-" && sql[i + 1] === "-") i = skipTo("\n", i);
    else if (c === "/" && sql[i + 1] === "*") i = skipTo("*/", i + 2);
    else if (c === ";") {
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

/** 文の先頭のコメントを除いた文字列（種類の判定用）。コメントだけの断片は文ではない */
function withoutLeadingComments(statement: string): string {
  return statement.replace(/^(\s+|--[^\n]*|\/\*[\s\S]*?\*\/)+/, "");
}

function hasCode(statement: string): boolean {
  return withoutLeadingComments(statement) !== "";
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
    const head = withoutLeadingComments(text);
    if (DEFER_FK_PRAGMA.test(head)) return { text, skip: true };
    const kind = UNSUPPORTED_STATEMENT.exec(head);
    if (kind)
      throw new LocalEnvironmentError(
        `seed-file が扱えない文（${kind[1].toUpperCase().replace(/\s+/g, " ")}）があります。取り込みは INSERT・UPDATE・DELETE・SELECT などの単純な文だけです。`,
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
};

type FsOps = Pick<typeof nodeFs, "readdirSync" | "lstatSync" | "realpathSync">;

export type BoundD1Deps = {
  /** 環境の保存先（例：`.wrangler/state/development`） */
  stateRoot: string;
  marker: MarkerStore;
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
  const dir = path.join(
    deps.stateRoot,
    "v3",
    "d1",
    "miniflare-D1DatabaseObject",
  );
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((name) => D1_FILE.test(name));
  } catch {
    // 保存先が無い＝まだ migration をしていない
  }
  if (names.length === 0) throw notFound("保存先に D1 のファイルがありません");
  const root = fs.realpathSync(deps.stateRoot);
  const files = names.map((name) => {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    const real = fs.realpathSync(file);
    const relative = path.relative(root, real);
    if (
      stat.isSymbolicLink() ||
      !stat.isFile() ||
      relative.startsWith("..") ||
      path.isAbsolute(relative)
    )
      throw notFound(
        "D1 のファイルが通常のファイルでない、または保存先の外です",
      );
    return file;
  });
  const table = `_seed_target_marker_${randomBytes(8).toString("hex")}`;
  const value = randomBytes(16).toString("hex");
  const handles: { file: string; db: SeedDatabase }[] = [];
  try {
    await deps.marker.create(table, value);
    for (const file of files)
      handles.push({ file, db: openSqlite(file, LOCK_WAIT_MS) });
    const matches = handles.filter(({ db }) => hasMarker(db, table, value));
    if (matches.length !== 1)
      throw notFound(
        matches.length === 0
          ? "バインディングの D1 が保存先の候補の中にありません"
          : "目印が複数のファイルにあり、決められません",
      );
    const [chosen] = matches;
    // 開いた後に、目印がまだあることを確かめ直す
    if (!hasMarker(chosen.db, table, value))
      throw notFound("確かめたあとにファイルが入れ替わりました");
    for (const { db } of handles) if (db !== chosen.db) db.close();
    handles.length = 0;
    return chosen.db;
  } catch (error) {
    for (const { db } of handles) db.close();
    throw error;
  } finally {
    // 主の処理の結果は変えない。消せなければ、表の名前だけを知らせる
    try {
      await deps.marker.drop(table);
    } catch {
      warn(
        `目印の表を消せませんでした：${table}（手元の D1 から手で消してください）`,
      );
    }
  }
}

const MARKER_TABLE = /^_seed_target_marker_[0-9a-f]{16}$/;

/** 表の名前は SQL に埋め込むので、自分で作った形だけを通す */
function assertMarkerTable(table: string): void {
  if (!MARKER_TABLE.test(table))
    throw new Error("目印の表の名前の形が不正です。");
}

function hasMarker(db: SeedDatabase, table: string, value: string): boolean {
  if (!MARKER_TABLE.test(table)) return false;
  const exists = db
    .prepare(
      "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .all(table);
  if (exists.length === 0) return false;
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
      try {
        if (proxy)
          await (proxy.env as { DB: D1Database }).DB.prepare(
            `DROP TABLE IF EXISTS ${table}`,
          ).run();
      } finally {
        await proxy?.dispose();
        proxy = undefined;
      }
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
    if (/^(SELECT|WITH)\b/i.test(withoutLeadingComments(text)))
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

/** 外部キーの不整合の行（表・行・親の表・何番目の外部キーか）を、比較できる文字列の集合にする */
function foreignKeyViolations(db: SeedDatabase): Set<string> {
  return new Set(
    db
      .prepare("PRAGMA foreign_key_check")
      .all()
      .map((row) =>
        JSON.stringify([row.table, row.rowid, row.parent, row.fkid]),
      ),
  );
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
      stateRoot: localStatePath(environment as "development" | "test"),
      marker: proxyMarkerStore(environment),
    }),
};
