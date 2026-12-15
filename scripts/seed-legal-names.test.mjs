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
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  decryptLegalName,
  encryptLegalName,
} from "../backend/src/lib/pii-crypto.ts";
import { LocalEnvironmentError } from "./local-env.ts";
import {
  assertLocalSeedEnvironment,
  checkStatements,
  openBoundD1,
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

// ---- レビュー 2 回目（#549） ----

const seedOptions = {
  environment: "development",
  options: [SEED],
  values: validValues,
};

function newFkDatabase() {
  const db = newDatabase();
  db.exec(
    "CREATE TABLE parents (id TEXT PRIMARY KEY); CREATE TABLE children (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parents(id));",
  );
  return db;
}
const ids = (db, table) =>
  db
    .prepare(`SELECT id FROM ${table} ORDER BY id`)
    .all()
    .map((row) => row.id);

test("#524 重大2: 途中で参照が解決する取り込み（子→親の順）は成功する", async () => {
  const db = newFkDatabase();
  const { deps } = setup(
    db,
    "INSERT INTO children (id, parent_id) VALUES ('c1', 'p1');\nINSERT INTO parents (id) VALUES ('p1');",
  );
  await runSeedFile(seedOptions, deps);
  assert.deepEqual(ids(db, "children"), ["c1"]);
});

test("#524 重大2: 未解決の参照が残る取り込みは、全体を取り消す（遅延の設定を入力が切り替えても）", async () => {
  for (const sql of [
    "INSERT INTO children (id, parent_id) VALUES ('c1', 'missing');",
    // 後始末の SQL と同じ、遅延の設定の切り替えを含む形
    "PRAGMA defer_foreign_keys = on;\nINSERT INTO children (id, parent_id) VALUES ('c1', 'missing');\nPRAGMA defer_foreign_keys = off;",
    "PRAGMA defer_foreign_keys = off;\nINSERT INTO children (id, parent_id) VALUES ('c1', 'missing');\nPRAGMA defer_foreign_keys = on;",
  ]) {
    const db = newFkDatabase();
    const { deps } = setup(
      db,
      `${insert("u1", "e2euser_a", "テスト太郎")}\n${sql}`,
    );
    await assert.rejects(() => runSeedFile(seedOptions, deps));
    assert.deepEqual(ids(db, "children"), []);
    assert.deepEqual(rowsOf(db), []);
  }
});

test("#524 重大2: 取り込みの前からある不整合は、無関係な取り込みを止めない（取り込みで増えた分だけを見る）", async () => {
  const db = newFkDatabase();
  db.exec(
    "PRAGMA foreign_keys = OFF; INSERT INTO children (id, parent_id) VALUES ('old', 'gone'); PRAGMA foreign_keys = ON;",
  );
  const { deps } = setup(db, insert("u1", "e2euser_a", "テスト太郎"));
  await runSeedFile(seedOptions, deps);
  assert.equal(rowsOf(db).length, 1);
});

test("#524 重大2・軽微1: 取り込みの SQL にトランザクションの制御・トリガー・ほかの PRAGMA があれば、DB を開く前に理由を示して断る", async () => {
  for (const sql of [
    "BEGIN;",
    "COMMIT;",
    "ROLLBACK;",
    "SAVEPOINT a;",
    "ATTACH DATABASE 'x.db' AS x;",
    "PRAGMA foreign_keys = OFF;",
    "CREATE TRIGGER t AFTER INSERT ON notes BEGIN INSERT INTO notes (id) VALUES ('x'); END;",
  ]) {
    const db = newDatabase();
    const { calls, deps } = setup(
      db,
      `${insert("u1", "e2euser_a", "テスト太郎")}\n${sql}`,
    );
    await assert.rejects(
      () => runSeedFile(seedOptions, deps),
      (error) =>
        error instanceof LocalEnvironmentError && error.message.length > 0,
    );
    assert.equal(calls.open, 0);
    assert.deepEqual(rowsOf(db), []);
  }
});

test("#524 軽微1: 引用した識別子（二重引用符・バッククォート・角括弧）の中の ; では文を分けない", async () => {
  assert.deepEqual(
    splitSqlStatements(
      "INSERT INTO \"a;b\" (id) VALUES ('1'); INSERT INTO `c;d` (id) VALUES ('2'); INSERT INTO [e;f] (id) VALUES ('3')",
    ),
    [
      "INSERT INTO \"a;b\" (id) VALUES ('1')",
      "INSERT INTO `c;d` (id) VALUES ('2')",
      "INSERT INTO [e;f] (id) VALUES ('3')",
    ],
  );
  const db = newDatabase();
  db.exec(
    'CREATE TABLE "a;b" (id TEXT); CREATE TABLE `c;d` (id TEXT); CREATE TABLE [e;f] (id TEXT);',
  );
  const { deps } = setup(
    db,
    "INSERT INTO \"a;b\" (id) VALUES ('1');\nINSERT INTO `c;d` (id) VALUES ('2');\nINSERT INTO [e;f] (id) VALUES ('3');",
  );
  await runSeedFile(seedOptions, deps);
  assert.deepEqual(ids(db, '"a;b"'), ["1"]);
  assert.deepEqual(ids(db, "`c;d`"), ["2"]);
  assert.deepEqual(ids(db, "[e;f]"), ["3"]);
});

test("#524 軽微3: 暗号化の途中に、同じ行が別の平文へ変わったときも、書き戻しを断って全体を取り消す", async () => {
  const db = newDatabase();
  const { deps } = setup(
    db,
    [
      insert("u1", "e2euser_a", "テスト太郎"),
      insert("u2", "e2euser_b", "テスト花子"),
    ].join("\n"),
    {
      encrypt: async (plain, k, aad) => {
        // v1: で始まらない別の平文に変わる（接頭辞の条件ではなく、読んだ時点の値の条件だけが止められる）
        db.exec(
          "UPDATE users SET legal_name = '別の架空の平文' WHERE id = 'u2'",
        );
        return encryptLegalName(plain, k, aad);
      },
    },
  );
  await assert.rejects(
    () => runSeedFile(seedOptions, deps),
    LocalEnvironmentError,
  );
  assert.deepEqual(rowsOf(db), []);
});

test("#524 軽微2: 別の接続が書き込み中のときは、待ってから、DB の値を含めずに理由を示して止め、どちらにも途中の変更が残らない", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "seed524-busy-"));
  const file = path.join(dir, "busy.sqlite");
  const holder = new DatabaseSync(file);
  holder.exec(
    "CREATE TABLE users (id TEXT PRIMARY KEY, login_id TEXT NOT NULL, legal_name TEXT NOT NULL); BEGIN IMMEDIATE; INSERT INTO users (id, login_id, legal_name) VALUES ('hold', 'plain_user', '保持中の架空の名前');",
  );
  const seeder = new DatabaseSync(file, { timeout: 50 });
  const { deps } = setup(null, insert("u1", "e2euser_a", "テスト太郎"), {
    openDatabase: () => seeder,
  });
  const started = Date.now();
  await assert.rejects(
    () => runSeedFile(seedOptions, deps),
    (error) => {
      assert.ok(error instanceof LocalEnvironmentError);
      assert.match(error.message, /別の処理/);
      assert.ok(!error.message.includes("保持中の架空の名前"));
      return true;
    },
  );
  assert.ok(Date.now() - started >= 40, "短い競合は待つ");
  holder.exec("ROLLBACK");
  assert.deepEqual(
    holder
      .prepare("SELECT id FROM users")
      .all()
      .map((row) => row.id),
    [],
  );
  holder.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---- 手元の D1 のファイルの特定（重大1。目印の表で、バインディングと同じ DB を選ぶ） ----

const HEX_A = `${"a".repeat(64)}.sqlite`;
const HEX_B = `${"b".repeat(64)}.sqlite`;

/** 作業場所（base）の下に `.wrangler/state/development` を作る。root は環境の保存先 */
function newState(names = [HEX_A, HEX_B]) {
  const base = mkdtempSync(path.join(os.tmpdir(), "seed524-state-"));
  const root = path.join(base, ".wrangler", "state", "development");
  const dir = path.join(root, "v3", "d1", "miniflare-D1DatabaseObject");
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const db = new DatabaseSync(path.join(dir, name));
    db.exec(
      "CREATE TABLE users (id TEXT PRIMARY KEY, login_id TEXT, legal_name TEXT)",
    );
    db.close();
  }
  // メタデータの SQLite は、候補に入れない
  new DatabaseSync(path.join(dir, "metadata.sqlite")).close();
  return { root, dir };
}

/** 保存先（root）から、作業場所（`.wrangler/state/<環境>` の 3 つ上）と保存先の指定を作る */
const locate = (root) => ({
  workspaceRoot: path.dirname(path.dirname(path.dirname(root))),
  stateRoot: root,
});
const workspaceOf = (root) => locate(root).workspaceRoot;

/** バインディングの代わり：指定したファイル（複数可）に目印の表を作り・消す。呼び出しの記録つき */
function markerInto(dir, targets, options = {}) {
  const log = { created: [], dropped: [], closed: 0 };
  return {
    log,
    store: {
      async close() {
        log.closed += 1;
      },
      async create(table, value) {
        log.created.push({ table, value });
        if (options.hangCreate) await new Promise(() => {});
        if (options.createError) throw new Error(options.createError);
        if (options.failCreate) throw new Error("目印の作成に失敗（テスト）");
        for (const name of targets) {
          const db = new DatabaseSync(path.join(dir, name));
          db.exec(`CREATE TABLE ${table} (v TEXT NOT NULL)`);
          db.prepare(`INSERT INTO ${table} (v) VALUES (?)`).run(value);
          db.close();
        }
      },
      async drop(table) {
        log.dropped.push(table);
        if (options.failDrop) throw new Error("消せない（テスト）");
        if (log.dropped.length <= (options.failDropTimes ?? 0))
          throw new Error("一時的に消せない（テスト）");
        for (const name of targets) {
          const db = new DatabaseSync(path.join(dir, name));
          db.exec(`DROP TABLE IF EXISTS ${table}`);
          db.close();
        }
      },
    },
  };
}

const tableNames = (file) => {
  const db = new DatabaseSync(file);
  const names = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  db.close();
  return names;
};

test("#524 重大1: 目印があるファイルだけを開き、別の DB には書かず、目印は消える", async () => {
  const { root, dir } = newState();
  const marker = markerInto(dir, [HEX_B]);
  const warnings = [];
  const db = await openBoundD1("development", {
    ...locate(root),
    marker: marker.store,
    warn: (text) => warnings.push(text),
  });
  db.exec(
    "INSERT INTO users (id, login_id, legal_name) VALUES ('u1', 'e2euser_a', 'x')",
  );
  db.close();
  const count = (name) => {
    const d = new DatabaseSync(path.join(dir, name));
    const n = d.prepare("SELECT COUNT(*) AS c FROM users").get().c;
    d.close();
    return n;
  };
  assert.equal(count(HEX_B), 1);
  assert.equal(count(HEX_A), 0);
  // 目印の表の名前・値は、本物の表と取り違えない形で、乱数だけ
  const [{ table, value }] = marker.log.created;
  assert.match(table, /^_seed_target_marker_[0-9a-f]{16}$/);
  assert.match(value, /^[0-9a-f]{32}$/);
  assert.deepEqual(marker.log.dropped, [table]);
  assert.ok(!tableNames(path.join(dir, HEX_B)).includes(table));
  assert.deepEqual(warnings, []);
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 重大1: 目印がどのファイルにも無い・複数にある・候補が無いときは、書き込む前に止める（目印は消す）", async () => {
  for (const [names, targets, expectCreate] of [
    [[HEX_A, HEX_B], [], true], // 不一致（バインディングの DB が候補の中に無い）
    [[HEX_A, HEX_B], [HEX_A, HEX_B], true], // あいまい
    [[], [], false], // 欠落
  ]) {
    const { root, dir } = newState(names);
    const marker = markerInto(dir, targets);
    await assert.rejects(
      () =>
        openBoundD1("development", { ...locate(root), marker: marker.store }),
      LocalEnvironmentError,
    );
    assert.equal(marker.log.created.length, expectCreate ? 1 : 0);
    assert.equal(marker.log.dropped.length, expectCreate ? 1 : 0);
    rmSync(workspaceOf(root), { recursive: true, force: true });
  }
});

test("#524 重大1: ファイル名の形が違う SQLite は候補に入れない（metadata.sqlite など）", async () => {
  const { root, dir } = newState([HEX_A]);
  const marker = markerInto(dir, ["metadata.sqlite"]);
  await assert.rejects(
    () => openBoundD1("development", { ...locate(root), marker: marker.store }),
    LocalEnvironmentError,
  );
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 重大1: リンク（別名）・通常のファイルでないもの・保存先の外を指すものは、開かずに止める", async () => {
  const { root, dir } = newState();
  const real = fs.realpathSync(root);
  for (const fake of [
    { isSymbolicLink: () => true, isFile: () => false },
    { isSymbolicLink: () => false, isFile: () => false },
  ]) {
    const marker = markerInto(dir, [HEX_A]);
    let opened = 0;
    await assert.rejects(
      () =>
        openBoundD1("development", {
          ...locate(root),
          marker: marker.store,
          fs: {
            ...fs,
            lstatSync: (file) =>
              String(file).endsWith(HEX_A) ? fake : fs.lstatSync(file),
          },
          openSqlite: () => {
            opened += 1;
            throw new Error("開いてはいけない");
          },
        }),
      LocalEnvironmentError,
    );
    assert.equal(opened, 0);
    assert.equal(marker.log.created.length, 0);
  }
  // 実際のパスが保存先の外
  const marker = markerInto(dir, [HEX_A]);
  await assert.rejects(
    () =>
      openBoundD1("development", {
        ...locate(root),
        marker: marker.store,
        fs: {
          ...fs,
          realpathSync: (file) =>
            String(file).endsWith(HEX_A)
              ? path.join(path.dirname(real), "elsewhere", HEX_A)
              : fs.realpathSync(file),
        },
      }),
    LocalEnvironmentError,
  );
  assert.equal(marker.log.created.length, 0);
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 重大1: 目印の作成が途中で失敗しても、目印の消去を試み、主の失敗を隠さない", async () => {
  const { root, dir } = newState();
  const marker = markerInto(dir, [HEX_A], { failCreate: true });
  await assert.rejects(
    () => openBoundD1("development", { ...locate(root), marker: marker.store }),
    /目印の作成に失敗/,
  );
  assert.equal(marker.log.dropped.length, 1);
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 軽微3: 目印の消去が一時的に失敗しても、やり直して消える（取り込みは続けられる）", async () => {
  const { root, dir } = newState();
  const marker = markerInto(dir, [HEX_A], { failDropTimes: 1 });
  const db = await openBoundD1("development", {
    ...locate(root),
    marker: marker.store,
    retryDelayMs: 0,
  });
  db.close();
  const [{ table }] = marker.log.created;
  assert.equal(marker.log.dropped.length, 2);
  assert.ok(!tableNames(path.join(dir, HEX_A)).includes(table));
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 軽微3: バインディング経由で消せなくても、確かめた接続で自分の目印だけを消す", async () => {
  const { root, dir } = newState();
  const marker = markerInto(dir, [HEX_A], { failDrop: true });
  const db = await openBoundD1("development", {
    ...locate(root),
    marker: marker.store,
    retryDelayMs: 0,
  });
  db.close();
  const [{ table }] = marker.log.created;
  assert.ok(!tableNames(path.join(dir, HEX_A)).includes(table));
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 軽微3: 最後まで消せないときは、取り込みを成功として扱わず（DB を渡さず）、表の名前だけを示して止める", async () => {
  const { root, dir } = newState();
  const marker = markerInto(dir, [HEX_A], { failDrop: true });
  let closed = 0;
  const seedDb = newDatabase();
  const { deps } = setup(seedDb, insert("u1", "e2euser_a", "テスト太郎"), {
    // 実際の入口と同じ形：開くのに失敗したら、シードは 1 文も流れない
    openDatabase: () =>
      openBoundD1("development", {
        ...locate(root),
        marker: marker.store,
        retryDelayMs: 0,
        openSqlite: (file, timeout) => {
          const real = new DatabaseSync(file, { timeout });
          return {
            exec: (sql) => {
              if (/^DROP TABLE/i.test(sql))
                throw new Error("消せない（テスト）");
              real.exec(sql);
            },
            prepare: (sql) => real.prepare(sql),
            close: () => {
              closed += 1;
              real.close();
            },
          };
        },
      }),
  });
  await assert.rejects(
    () => runSeedFile(seedOptions, deps),
    (error) => {
      const [{ table, value }] = marker.log.created;
      assert.ok(error instanceof LocalEnvironmentError);
      assert.ok(error.message.includes(table));
      assert.ok(!error.message.includes(value));
      assert.ok(!error.message.includes("消せない（テスト）"));
      return true;
    },
  );
  assert.deepEqual(rowsOf(seedDb), []);
  assert.equal(closed, 2);
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 重大1: 確かめたファイルの接続をそのまま書き込みに使う（開き直さない）", async () => {
  const { root, dir } = newState();
  const marker = markerInto(dir, [HEX_B]);
  const opened = [];
  const db = await openBoundD1("development", {
    ...locate(root),
    marker: marker.store,
    openSqlite: (file, timeout) => {
      opened.push(path.basename(file));
      return new DatabaseSync(file, { timeout });
    },
  });
  db.close();
  assert.deepEqual(opened.sort(), [HEX_A, HEX_B]);
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

// ---- レビュー 3 回目（#549） ----

const STATE_CHAIN = [
  ".wrangler",
  "state",
  "development",
  "v3",
  "d1",
  "miniflare-D1DatabaseObject",
];

/** 指定した絶対パスだけを、リンク（ジャンクションを含む）として見せる lstat */
const linkAt = (target, after = 0) => {
  let calls = 0;
  return (file, ...rest) => {
    const stat = fs.lstatSync(file, ...rest);
    if (path.resolve(String(file)) === path.resolve(target)) {
      calls += 1;
      if (calls > after)
        return {
          ...stat,
          isSymbolicLink: () => true,
          isFile: () => false,
          isDirectory: () => false,
        };
    }
    return stat;
  };
};

test("#524 重大1: 保存先の経路のどのフォルダがリンク（ジャンクション）でも、目印の作成も SQLite を開くことも 0 件", async () => {
  for (let i = 0; i < STATE_CHAIN.length; i += 1) {
    const { root, dir } = newState();
    const base = workspaceOf(root);
    const target = path.join(base, ...STATE_CHAIN.slice(0, i + 1));
    const marker = markerInto(dir, [HEX_A]);
    let opened = 0;
    await assert.rejects(
      () =>
        openBoundD1("development", {
          ...locate(root),
          marker: marker.store,
          fs: { ...fs, lstatSync: linkAt(target) },
          openSqlite: () => {
            opened += 1;
            throw new Error("開いてはいけない");
          },
        }),
      LocalEnvironmentError,
    );
    assert.equal(marker.log.created.length, 0, STATE_CHAIN[i]);
    assert.equal(opened, 0, STATE_CHAIN[i]);
    rmSync(base, { recursive: true, force: true });
  }
});

test("#524 重大1: 保存先の実パスが、作業場所の `.wrangler/state/<環境>` の下でない（別のフォルダを指す）ときも、0 件で止める", async () => {
  const { root, dir } = newState();
  const marker = markerInto(dir, [HEX_A]);
  let opened = 0;
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), "seed524-elsewhere-"));
  await assert.rejects(
    () =>
      openBoundD1("development", {
        ...locate(root),
        marker: marker.store,
        fs: {
          ...fs,
          realpathSync: (file, ...rest) =>
            path.resolve(String(file)) ===
            path.resolve(root, "v3", "d1", "miniflare-D1DatabaseObject")
              ? elsewhere
              : fs.realpathSync(file, ...rest),
        },
        openSqlite: () => {
          opened += 1;
          throw new Error("開いてはいけない");
        },
      }),
    LocalEnvironmentError,
  );
  assert.equal(marker.log.created.length, 0);
  assert.equal(opened, 0);
  rmSync(workspaceOf(root), { recursive: true, force: true });
  rmSync(elsewhere, { recursive: true, force: true });
});

test("#524 重大1: 保存先の指定が `.wrangler/state/<環境>` でなければ、0 件で止める", async () => {
  const { root, dir } = newState();
  const marker = markerInto(dir, [HEX_A]);
  for (const stateRoot of [dir, path.join(root, "..", "test"), os.tmpdir()]) {
    await assert.rejects(
      () =>
        openBoundD1("development", {
          workspaceRoot: workspaceOf(root),
          stateRoot,
          marker: marker.store,
        }),
      LocalEnvironmentError,
    );
  }
  assert.equal(marker.log.created.length, 0);
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 重大1: 目印を作っている間に経路がリンクに入れ替わったら、開く直前の確かめ直しで止める（開くのは 0 件・目印は消す）", async () => {
  const { root, dir } = newState();
  const target = path.join(workspaceOf(root), ...STATE_CHAIN.slice(0, 3));
  const marker = markerInto(dir, [HEX_A]);
  let opened = 0;
  // 1 回目（目印を作る前）の確かめは通り、2 回目（開く直前）からリンクに見える
  await assert.rejects(
    () =>
      openBoundD1("development", {
        ...locate(root),
        marker: marker.store,
        fs: { ...fs, lstatSync: linkAt(target, 1) },
        openSqlite: () => {
          opened += 1;
          throw new Error("開いてはいけない");
        },
      }),
    LocalEnvironmentError,
  );
  assert.equal(marker.log.created.length, 1);
  assert.equal(opened, 0);
  assert.equal(marker.log.dropped.length, 1);
  rmSync(workspaceOf(root), { recursive: true, force: true });
});

test("#524 軽微2: 目印の作成が DB のロックの競合になるときは、守る DB を開く前に、競合と分かる理由で止め、後始末も試みる", async () => {
  for (const options of [
    { createError: "D1_ERROR: database is locked" },
    { hangCreate: true },
  ]) {
    const { root, dir } = newState();
    const marker = markerInto(dir, [HEX_A], options);
    let opened = 0;
    await assert.rejects(
      () =>
        openBoundD1("development", {
          ...locate(root),
          marker: marker.store,
          lockWaitMs: 30,
          retryDelayMs: 0,
          openSqlite: () => {
            opened += 1;
            throw new Error("開いてはいけない");
          },
        }),
      (error) => {
        assert.ok(error instanceof LocalEnvironmentError);
        assert.match(error.message, /別の処理/);
        return true;
      },
    );
    assert.equal(opened, 0);
    assert.ok(marker.log.dropped.length >= 1);
    assert.equal(marker.log.closed, 1);
    rmSync(workspaceOf(root), { recursive: true, force: true });
  }
});

test("#524 軽微1: トリガー・制御文の宣言の途中にコメントがあっても、DB を開く前に、文の種類が分かる理由で断る", async () => {
  for (const [sql, kind] of [
    [
      "CREATE /* 注釈 */ TRIGGER t AFTER INSERT ON notes BEGIN SELECT 1; END;",
      "CREATE TRIGGER",
    ],
    [
      "CREATE -- 注釈\nTEMP /* x */ TRIGGER t AFTER INSERT ON notes BEGIN SELECT 1; END;",
      "CREATE TRIGGER",
    ],
    ["/* a */ PRAGMA /* b */ foreign_keys = OFF;", "PRAGMA"],
    ["BEGIN /* c */ ;", "BEGIN"],
    ["ATTACH /* c */ DATABASE 'x.db' AS x;", "ATTACH"],
  ]) {
    const db = newDatabase();
    const { calls, deps } = setup(
      db,
      `${insert("u1", "e2euser_a", "テスト太郎")}\n${sql}`,
    );
    await assert.rejects(
      () => runSeedFile(seedOptions, deps),
      (error) =>
        error instanceof LocalEnvironmentError && error.message.includes(kind),
    );
    assert.equal(calls.open, 0);
    assert.deepEqual(rowsOf(db), []);
  }
});

test("#524 軽微1: コメントが挟まった後始末の遅延の設定も、読み飛ばして取り込める", async () => {
  const db = newFkDatabase();
  const { deps } = setup(
    db,
    "PRAGMA /* 注釈 */ defer_foreign_keys = /* x */ on;\nINSERT INTO parents (id) VALUES ('p1');\n-- 末尾\nPRAGMA defer_foreign_keys = off;",
  );
  await runSeedFile(seedOptions, deps);
  assert.deepEqual(ids(db, "parents"), ["p1"]);
});

test("#524 重大2: 既存の違反を変えずに別の行を取り込むときは成功する", async () => {
  const db = newFkDatabase();
  db.exec(
    "PRAGMA foreign_keys = OFF; INSERT INTO children (id, parent_id) VALUES ('old', 'gone'); PRAGMA foreign_keys = ON;",
  );
  const { deps } = setup(
    db,
    "INSERT INTO parents (id) VALUES ('p1');\nINSERT INTO children (id, parent_id) VALUES ('c1', 'p1');",
  );
  await runSeedFile(seedOptions, deps);
  assert.deepEqual(ids(db, "children"), ["c1", "old"]);
});

test("#524 重大2: 既存の違反の参照の先が、別の存在しない親に変わるときは、親・子・seed の変更をまとめて取り消す", async () => {
  const db = newFkDatabase();
  db.exec(
    "PRAGMA foreign_keys = OFF; INSERT INTO children (id, parent_id) VALUES ('old', 'gone'); PRAGMA foreign_keys = ON;",
  );
  const { deps } = setup(
    db,
    [
      insert("u1", "e2euser_a", "テスト太郎"),
      "INSERT INTO parents (id) VALUES ('p1');",
      "UPDATE children SET parent_id = 'gone2' WHERE id = 'old';",
    ].join("\n"),
  );
  await assert.rejects(
    () => runSeedFile(seedOptions, deps),
    LocalEnvironmentError,
  );
  assert.deepEqual(ids(db, "parents"), []);
  assert.deepEqual(rowsOf(db), []);
  assert.equal(
    db.prepare("SELECT parent_id AS p FROM children WHERE id = 'old'").get().p,
    "gone",
  );
});

test("#524 重大2: 行を識別できない（WITHOUT ROWID の）表の不整合は、まとめて畳まず断る", async () => {
  const db = newFkDatabase();
  db.exec(
    "CREATE TABLE wr (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parents(id)) WITHOUT ROWID;",
  );
  const { deps } = setup(
    db,
    "INSERT INTO wr (id, parent_id) VALUES ('w1', 'missing');",
  );
  await assert.rejects(
    () => runSeedFile(seedOptions, deps),
    LocalEnvironmentError,
  );
  assert.deepEqual(ids(db, "wr"), []);
});

test("#524 退行: 既存の E2E のシード（e2e/seeds の全ファイル）は、取り込みの確かめを通る", () => {
  const files = fs
    .readdirSync("e2e/seeds")
    .filter((name) => name.endsWith(".sql"));
  assert.ok(files.length > 100);
  for (const name of files) {
    const statements = checkStatements(
      splitSqlStatements(fs.readFileSync(`e2e/seeds/${name}`, "utf8")),
    );
    assert.ok(statements.length > 0, name);
  }
});
