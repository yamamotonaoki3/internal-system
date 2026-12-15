// #524：シードの本名の暗号化（development・test の手元の D1 だけ）。
// 期待：
//   - 入口（runSeedFile）は、環境の名前（development・test だけ・大小も区別）・追加の引数・接続先の種類（D1 以外は拒否）・鍵の検証を、
//     DB を開く前・ファイルを読む前に行う。拒否のときは DB への呼び出しが 0 件
//   - 取り込み・暗号化・書き戻しは 1 つのトランザクション。途中で失敗したら、新しい利用者も平文も確定しない
//   - 書き戻しは、読んだ時点の値を条件にした束縛付きの UPDATE。別の処理が先に更新した行は上書きしない
//   - 平文の選別は 1 か所（接頭辞 v1: の大小を区別）。壊れた暗号の形は成功として扱わず止める
// 実際の SQLite（node:sqlite のメモリ上の DB）で確かめる。名前は架空のもの。
// 実行：node --test scripts/seed-legal-names.test.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  decryptLegalName,
  encryptLegalName,
} from "../backend/src/lib/pii-crypto.ts";
import { LocalEnvironmentError } from "./local-env.ts";
import {
  assertLocalSeedEnvironment,
  runSeedFile,
  splitSqlStatements,
} from "./seed-legal-names.ts";

// テスト専用の使い捨ての鍵（実際の環境の鍵ではない）
const key = randomBytes(32).toString("base64url");
const validValues = { PII_ENCRYPTION_KEY: key };
const SEED = "e2e/seeds/example.sql";

function newDatabase() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE users (id TEXT PRIMARY KEY, login_id TEXT NOT NULL, legal_name TEXT NOT NULL); CREATE TABLE notes (id TEXT PRIMARY KEY);",
  );
  return db;
}

/** 実際の SQLite を、入口の依存の形（開く・読む）に合わせる。close は呼び出しの記録だけ（結果をあとで調べるため閉じない） */
function setup(db, sql, overrides = {}) {
  const calls = { open: 0, read: 0, close: 0 };
  const deps = {
    readFile: () => {
      calls.read += 1;
      return sql;
    },
    openDatabase: () => {
      calls.open += 1;
      return {
        exec: (text) => db.exec(text),
        prepare: (text) => db.prepare(text),
        close: () => {
          calls.close += 1;
        },
      };
    },
    ...overrides,
  };
  return { calls, deps };
}

const rowsOf = (db) =>
  db.prepare("SELECT id, legal_name FROM users ORDER BY id").all();
const insert = (id, login, name) =>
  `INSERT INTO users (id, login_id, legal_name) VALUES ('${id}', '${login}', '${name}');`;

test("#524 AC-2: development と test の手元の D1 だけを対象にする", () => {
  assert.doesNotThrow(() => assertLocalSeedEnvironment("development", []));
  assert.doesNotThrow(() => assertLocalSeedEnvironment("test", []));
});

test("#524 AC-2: ほかの環境・環境名の大小違い・追加の引数は、止める", () => {
  for (const environment of [
    "production",
    "staging",
    "Development",
    "TEST",
    "",
    undefined,
  ]) {
    assert.throws(
      () => assertLocalSeedEnvironment(environment, []),
      LocalEnvironmentError,
    );
  }
  for (const option of ["--persist-to", "--env", "production"]) {
    assert.throws(
      () => assertLocalSeedEnvironment("development", [option]),
      LocalEnvironmentError,
    );
  }
});

test("#524 AC-2: 入口が拒否するとき（環境・引数・ファイル・接続先・鍵）は、ファイルも DB も開かない", async () => {
  const cases = [
    ["production", [SEED], validValues],
    ["Development", [SEED], validValues],
    ["development", [], validValues],
    ["development", [SEED, "extra"], validValues],
    ["development", ["../secrets.sql"], validValues],
    ["development", ["e2e/seeds/a.txt"], validValues],
    // 許可した環境の名前でも、接続先が PostgreSQL なら D1 には流さない（psql・Wrangler とも起動しない）
    [
      "development",
      [SEED],
      { ...validValues, DATABASE_URL: "postgres://localhost/example" },
    ],
    [
      "test",
      [SEED],
      {
        ...validValues,
        CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE:
          "postgres://localhost/example_test",
      },
    ],
    // 鍵が無い・不正
    ["development", [SEED], {}],
    ["development", [SEED], { PII_ENCRYPTION_KEY: "" }],
    ["test", [SEED], { PII_ENCRYPTION_KEY: "短すぎる鍵" }],
  ];
  for (const [environment, options, values] of cases) {
    const db = newDatabase();
    const { calls, deps } = setup(db, insert("u1", "e2euser_a", "テスト太郎"));
    await assert.rejects(
      () => runSeedFile({ environment, options, values }, deps),
      LocalEnvironmentError,
    );
    assert.deepEqual(calls, { open: 0, read: 0, close: 0 });
    assert.deepEqual(rowsOf(db), []);
  }
});

test("#524 AC-2: 鍵が無い・不正なときは項目の名前だけを示し、鍵の値は出さない", async () => {
  for (const bad of [undefined, "", "短すぎる鍵"]) {
    const { deps } = setup(newDatabase(), "");
    await assert.rejects(
      () =>
        runSeedFile(
          {
            environment: "development",
            options: [SEED],
            values: { PII_ENCRYPTION_KEY: bad },
          },
          deps,
        ),
      (error) => {
        assert.ok(error instanceof LocalEnvironmentError);
        assert.match(error.message, /PII_ENCRYPTION_KEY/);
        if (bad) assert.ok(!error.message.includes(bad));
        return true;
      },
    );
  }
});

test("#524 AC-2・AC-3: 取り込んだ平文の本名を暗号化し、利用者のIDで復号すると日本語の元の名前に戻る", async () => {
  const db = newDatabase();
  const { calls, deps } = setup(
    db,
    [
      insert("u1", "e2euser_a", "テスト太郎"),
      insert("u2", "testuser_b", "テスト花子"),
      insert("u3", "general_001", "テスト次郎"),
    ].join("\n"),
  );
  await runSeedFile(
    { environment: "development", options: [SEED], values: validValues },
    deps,
  );
  const rows = Object.fromEntries(rowsOf(db).map((r) => [r.id, r.legal_name]));
  assert.equal(await decryptLegalName(rows.u1, key, "u1"), "テスト太郎");
  assert.equal(await decryptLegalName(rows.u2, key, "u2"), "テスト花子");
  // テスト用の接頭辞でない利用者には触れない
  assert.equal(rows.u3, "テスト次郎");
  assert.equal(calls.close, 1);
});

test("#524 AC-3: 同じシードを 2 回流しても、暗号化済みの行を二重に暗号化しない", async () => {
  const db = newDatabase();
  const sql = `INSERT OR IGNORE INTO users (id, login_id, legal_name) VALUES ('u1', 'e2euser_a', 'テスト太郎');`;
  const run = () =>
    runSeedFile(
      { environment: "test", options: [SEED], values: validValues },
      setup(db, sql).deps,
    );
  await run();
  const first = rowsOf(db)[0].legal_name;
  await run();
  assert.equal(rowsOf(db)[0].legal_name, first);
  assert.equal(await decryptLegalName(first, key, "u1"), "テスト太郎");
});

test("#524 軽微1: 平文の選別は 1 か所。版の大小違い・接頭辞の違う行・一般の利用者を取り違えない", async () => {
  const good = await encryptLegalName("テスト太郎", key, "u1");
  const db = newDatabase();
  const { deps } = setup(
    db,
    [
      insert("u1", "e2euser_a", good), // 暗号化済み：そのまま
      insert("u2", "e2euser_b", "V1:大文字の版"), // 版の大小が違う：平文として暗号化する
      insert("u3", "e2euserX", "テスト三郎"), // 接頭辞の _ が違う：触れない
      insert("u4", "E2EUSER_c", "テスト四郎"), // 大小が違う：触れない
      insert("u5", "plain_user", "テスト五郎"), // 一般の利用者：触れない
    ].join("\n"),
  );
  await runSeedFile(
    { environment: "development", options: [SEED], values: validValues },
    deps,
  );
  const rows = Object.fromEntries(rowsOf(db).map((r) => [r.id, r.legal_name]));
  assert.equal(rows.u1, good);
  assert.equal(await decryptLegalName(rows.u2, key, "u2"), "V1:大文字の版");
  assert.equal(rows.u3, "テスト三郎");
  assert.equal(rows.u4, "テスト四郎");
  assert.equal(rows.u5, "テスト五郎");
});

test("#524 軽微1: v1: で始まるが暗号の形でない行は、成功として扱わず止め、何も確定しない", async () => {
  const db = newDatabase();
  const { deps } = setup(
    db,
    [
      insert("u1", "e2euser_a", "テスト太郎"),
      insert("u2", "e2euser_b", "v1:壊れた形"),
    ].join("\n"),
  );
  await assert.rejects(() =>
    runSeedFile(
      { environment: "development", options: [SEED], values: validValues },
      deps,
    ),
  );
  assert.deepEqual(rowsOf(db), []);
});

test("#524 重大1: 暗号化が途中で失敗したら、取り込んだ利用者も平文も確定しない", async () => {
  const db = newDatabase();
  db.exec("INSERT INTO notes (id) VALUES ('existing');");
  let count = 0;
  const { calls, deps } = setup(
    db,
    [
      insert("u1", "e2euser_a", "テスト太郎"),
      insert("u2", "e2euser_b", "テスト花子"),
      "INSERT INTO notes (id) VALUES ('seeded');",
    ].join("\n"),
    {
      encrypt: async (plain, k, aad) => {
        count += 1;
        if (count === 2) throw new Error("暗号化に失敗（テスト）");
        return encryptLegalName(plain, k, aad);
      },
    },
  );
  await assert.rejects(
    () =>
      runSeedFile(
        { environment: "development", options: [SEED], values: validValues },
        deps,
      ),
    /暗号化に失敗/,
  );
  assert.deepEqual(rowsOf(db), []);
  assert.deepEqual(
    db
      .prepare("SELECT id FROM notes")
      .all()
      .map((row) => row.id),
    ["existing"],
  );
  assert.equal(calls.close, 1);
});

test("#524 重大1: シードの途中の文が失敗しても、先の文は確定しない", async () => {
  const db = newDatabase();
  const { deps } = setup(
    db,
    [
      insert("u1", "e2euser_a", "テスト太郎"),
      "INSERT INTO no_such_table VALUES (1);",
    ].join("\n"),
  );
  await assert.rejects(() =>
    runSeedFile(
      { environment: "development", options: [SEED], values: validValues },
      deps,
    ),
  );
  assert.deepEqual(rowsOf(db), []);
});

test("#524 軽微2: 読んだあとに別の処理が更新した行は、古い値で上書きせず、失敗として全体を取り消す", async () => {
  const db = newDatabase();
  const { deps } = setup(
    db,
    [
      insert("u1", "e2euser_a", "テスト太郎"),
      insert("u2", "e2euser_b", "テスト花子"),
    ].join("\n"),
    {
      encrypt: async (plain, k, aad) => {
        // 暗号化している間に、別の処理が u2 の本名を更新したことにする
        db.exec(
          "UPDATE users SET legal_name = 'v1:別の処理の値' WHERE id = 'u2'",
        );
        return encryptLegalName(plain, k, aad);
      },
    },
  );
  await assert.rejects(
    () =>
      runSeedFile(
        { environment: "development", options: [SEED], values: validValues },
        deps,
      ),
    LocalEnvironmentError,
  );
  // 全体が取り消され、シードで入れた行は確定しない
  assert.deepEqual(rowsOf(db), []);
});

test("#524: 利用者IDが英数字以外なら、書き戻さず止める", async () => {
  const db = newDatabase();
  const { deps } = setup(db, insert("a-b", "e2euser_a", "テスト太郎"));
  await assert.rejects(
    () =>
      runSeedFile(
        { environment: "development", options: [SEED], values: validValues },
        deps,
      ),
    /利用者IDの形式が不正/,
  );
  assert.deepEqual(rowsOf(db), []);
});

test('#524 退行: SELECT の結果を、E2E の後始末の確認が読む JSON の形（"remaining_x": 0）で標準出力へ出す', async () => {
  const db = newDatabase();
  const out = [];
  const { deps } = setup(
    db,
    [
      "-- 後始末のコメント; セミコロンを含む",
      "/* ブロックの注釈; も同じ */",
      insert("u1", "e2euser_a", "テスト;太郎 -- 付き"),
      "SELECT COUNT(*) AS remaining_users FROM users WHERE login_id = 'none';",
      "SELECT (SELECT COUNT(*) FROM notes) AS remaining_notes;",
    ].join("\n"),
    { write: (text) => out.push(text) },
  );
  await runSeedFile(
    { environment: "test", options: [SEED], values: validValues },
    deps,
  );
  const text = out.join("\n");
  assert.match(text, /"remaining_users":\s*0\b/);
  assert.match(text, /"remaining_notes":\s*0\b/);
  // 文字列の中の ; と -- では文を分けず、本名は元のまま暗号化される
  const [row] = rowsOf(db);
  assert.equal(
    await decryptLegalName(row.legal_name, key, "u1"),
    "テスト;太郎 -- 付き",
  );
});

test("#524 退行: SELECT が無いシードは、何も出力しない", async () => {
  const out = [];
  const { deps } = setup(
    newDatabase(),
    insert("u1", "e2euser_a", "テスト太郎"),
    { write: (text) => out.push(text) },
  );
  await runSeedFile(
    { environment: "test", options: [SEED], values: validValues },
    deps,
  );
  assert.deepEqual(out, []);
});

test("#524 退行: 文の分割は、引用符・コメントの中の ; を無視し、空の文を捨てる", () => {
  assert.deepEqual(
    splitSqlStatements(
      "SELECT 'a;b'; -- c;d\nSELECT \"x;y\" /* e;f */;;\n  ;SELECT 'it''s;ok'",
    ),
    // 文の前のコメントは、その文に付いたまま（実行には影響しない）
    ["SELECT 'a;b'", '-- c;d\nSELECT "x;y" /* e;f */', "SELECT 'it''s;ok'"],
  );
});
