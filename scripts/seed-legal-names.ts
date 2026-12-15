// シードの流し込みと本名の暗号化（#524）。アプリは暗号化した値（ADR-0013）しか読めないため、E2E 用のシードが平文で入れた本名を、本番と同じ関数で暗号化する。
// scripts/db-local.ts は読み込むと実行されるため、判定・流し込みをここに切り出してテストできるようにする。
//
// 手元の D1（development・test）だけを対象にする。Miniflare が保存した D1 の SQLite のファイルを、1 つのトランザクションで
// 「シードの取り込み → 平文の本名の読み出し → 暗号化 → 条件付きの書き戻し」まで行い、最後まで成功したときだけ確定する。
// 途中で失敗（鍵・暗号化・SQL）したら全体を取り消すので、平文の本名や中途半端な利用者は残らない。
import { readdirSync, readFileSync } from "node:fs";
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
  openDatabase(environment: string): SeedDatabase;
  /** 本番と同じ暗号化（既定）。テストで差し替えるための口 */
  encrypt?: (plain: string, key: string, aad: string) => Promise<string>;
  /** SELECT の結果の出力先（既定は標準出力） */
  write?: (text: string) => void;
};

/**
 * SQL のファイルを文に分ける。引用符（`'…'`・`"…"`。同じ引用符が 2 つ続くものは引用符そのもの）と、行末までのコメント・ブロックのコメントの中の `;` では分けない。空の文は捨てる。
 * 取り込みの文は、シードが書く単純な文（INSERT・DELETE・UPDATE・SELECT・PRAGMA）だけを想定する（トリガーの本体の `;` は扱わない）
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
    if (c === "'" || c === '"') {
      // 引用符の中。同じ引用符が 2 つ続くものは、引用符そのもの
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === c) {
          if (sql[j + 1] === c) j += 2;
          else break;
        } else j += 1;
      }
      i = j + 1;
    } else if (c === "-" && sql[i + 1] === "-") i = skipTo("\n", i);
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

/** Miniflare が保存した手元の D1 の SQLite のファイルを開く（1 つだけ。見つからない・複数なら止める） */
export function openLocalD1(environment: string): SeedDatabase {
  assertLocalSeedEnvironment(environment, []);
  const dir = path.join(
    localStatePath(environment as "development" | "test"),
    "v3",
    "d1",
    "miniflare-D1DatabaseObject",
  );
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((name) =>
      /^[0-9a-f]{64}\.sqlite$/.test(name),
    );
  } catch {
    // 保存先が無い＝まだ migration をしていない。原因を利用者に伝えて止める
  }
  if (names.length !== 1)
    throw new LocalEnvironmentError(
      `手元の D1 が見つかりません。先に db:migrate（環境 ${environment}）を実行してください。`,
    );
  return new DatabaseSync(path.join(dir, names[0])) as unknown as SeedDatabase;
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
  const sql = deps.readFile(file);
  const encrypt = deps.encrypt ?? encryptLegalName;
  const write = deps.write ?? console.log;
  const db = deps.openDatabase(environment as string);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      // D1 の取り込みと同じく、外部キーは確定のときに確かめる
      db.exec("PRAGMA defer_foreign_keys = ON");
      // SELECT の結果（後始末の SQL の残数など）は、Wrangler の出力と同じ JSON の形で出す。E2E の後始末の確認が読む
      const selected: { results: Record<string, unknown>[]; success: true }[] =
        [];
      for (const statement of splitSqlStatements(sql)) {
        if (/^(SELECT|WITH)\b/i.test(withoutLeadingComments(statement)))
          selected.push({
            results: db.prepare(statement).all(),
            success: true,
          });
        else db.exec(statement);
      }
      const count = await encryptSeededLegalNames(db, key, encrypt);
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
  openDatabase: openLocalD1,
};
