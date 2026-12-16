// #524：シードの本名の暗号化（development・test の手元の D1 だけ）。
// 期待：
//   - 2 段：①取り込み（wrangler d1 execute --local --file）②暗号化（Wrangler の D1 バインディングで読み、束縛付きの UPDATE を batch で書き戻す）
//   - 入口の確かめ（環境・引数・ファイル名・接続先の種類・鍵）は、①の前に行う。拒否のときは Wrangler も psql も起動しない
//   - 書き戻しは、読んだ時点の値を条件にする。変更の件数が 1 でなければ失敗にする
//   - ②の失敗は、0 以外で終わり、入れ直しの手順を示す。鍵や名前の値は出さない
// ②は、getPlatformProxy が返す実際の D1（一時の保存先）で確かめる。名前は架空のもの。
// 実行：node --test scripts/seed-legal-names.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getPlatformProxy } from "wrangler";
import {
  decryptLegalName,
  encryptLegalName,
} from "../backend/src/lib/pii-crypto.ts";
import { LocalEnvironmentError } from "./local-env.ts";
import {
  assertLocalSeedEnvironment,
  encryptSeededLegalNames,
  runSeedFile,
} from "./seed-legal-names.ts";

// テスト専用の使い捨ての鍵（実際の環境の鍵ではない）
const key = randomBytes(32).toString("base64url");
const validValues = { PII_ENCRYPTION_KEY: key };
const SEED = "e2e/seeds/example.sql";
const seedInput = {
  environment: "development",
  options: [SEED],
  values: validValues,
};

// ---- ②で使う実際の D1（一時の保存先） ----

let dir;
let proxy;
let d1;

before(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "seed524-d1-"));
  const config = path.join(dir, "wrangler.json");
  writeFileSync(
    config,
    JSON.stringify({
      name: "seed524-test",
      compatibility_date: "2026-01-01",
      d1_databases: [
        { binding: "DB", database_name: "seed524", database_id: "seed524" },
      ],
    }),
  );
  proxy = await getPlatformProxy({
    configPath: config,
    persist: { path: path.join(dir, "v3") },
    envFiles: [],
    remoteBindings: false,
  });
  d1 = proxy.env.DB;
  await d1
    .prepare(
      "CREATE TABLE users (id TEXT PRIMARY KEY, login_id TEXT NOT NULL, legal_name TEXT NOT NULL)",
    )
    .run();
});

after(async () => {
  await proxy?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await d1.prepare("DELETE FROM users").run();
});

const insert = (id, login, name) =>
  d1
    .prepare("INSERT INTO users (id, login_id, legal_name) VALUES (?, ?, ?)")
    .bind(id, login, name)
    .run();
const names = async () =>
  Object.fromEntries(
    (
      await d1.prepare("SELECT id, legal_name FROM users ORDER BY id").all()
    ).results.map((row) => [row.id, row.legal_name]),
  );

/** 入口の依存の代わり。呼び出しの順を記録し、②には実際の D1 を渡す */
function setup(overrides = {}) {
  const calls = [];
  const deps = {
    importSeed: async (environment, file) => {
      calls.push(`import ${environment} ${file}`);
    },
    openBinding: async (environment) => {
      calls.push(`open ${environment}`);
      return {
        db: d1,
        dispose: async () => {
          calls.push("dispose");
        },
      };
    },
    ...overrides,
  };
  return { calls, deps };
}

// ---- 入口の確かめ ----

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

test("#524 AC-2: 入口が拒否するとき（環境・引数・ファイル・接続先・鍵）は、取り込みも DB を開くことも 0 件", async () => {
  const cases = [
    ["production", [SEED], validValues],
    ["Development", [SEED], validValues],
    ["development", [], validValues],
    ["development", [SEED, "extra"], validValues],
    ["development", ["../secrets.sql"], validValues],
    ["development", ["e2e/seeds/a.txt"], validValues],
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
    ["development", [SEED], {}],
    ["development", [SEED], { PII_ENCRYPTION_KEY: "" }],
    ["test", [SEED], { PII_ENCRYPTION_KEY: "短すぎる鍵" }],
  ];
  for (const [environment, options, values] of cases) {
    const { calls, deps } = setup();
    await assert.rejects(
      () => runSeedFile({ environment, options, values }, deps),
      LocalEnvironmentError,
    );
    assert.deepEqual(calls, []);
  }
});

test("#524 AC-2: 鍵が無い・不正なときは項目の名前だけを示し、鍵の値は出さない", async () => {
  for (const bad of [undefined, "", "短すぎる鍵"]) {
    await assert.rejects(
      () =>
        runSeedFile(
          { ...seedInput, values: { PII_ENCRYPTION_KEY: bad } },
          setup().deps,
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

// ---- 2 段の流れ ----

test("#524 AC-2: 取り込み→暗号化の順に行い、最後にバインディングを後片付けする", async () => {
  const { calls, deps } = setup();
  await runSeedFile(seedInput, deps);
  assert.deepEqual(calls, [
    `import development ${SEED}`,
    "open development",
    "dispose",
  ]);
});

test("#524: 取り込みが失敗したら、暗号化へ進まず、失敗を呼び出し元へ伝える", async () => {
  const { calls, deps } = setup({
    importSeed: async () => {
      throw new Error("取り込みに失敗（テスト）");
    },
  });
  await assert.rejects(() => runSeedFile(seedInput, deps), /取り込みに失敗/);
  assert.deepEqual(calls, []);
});

test("#524 AC-2・AC-3: テスト用の利用者の平文の本名を暗号化し、同じ利用者IDで復号すると元に戻る。暗号化済みの行・一般の利用者は変えない", async () => {
  const done = await encryptLegalName("テスト三郎", key, "u3");
  await insert("u1", "e2euser_a", "テスト太郎");
  await insert("u2", "testuser_b", "テスト花子");
  await insert("u3", "e2euser_c", done);
  await insert("u4", "general_001", "テスト次郎");
  await insert("u5", "E2EUSER_d", "テスト四郎"); // 大小が違う接頭辞
  await insert("u6", "e2euserX", "テスト五郎"); // _ が違う接頭辞
  await insert("u7", "e2euser_e", "V1:大文字の版"); // 版の大小が違う＝平文
  assert.equal(await encryptSeededLegalNames(d1, key), 3);
  const rows = await names();
  assert.equal(await decryptLegalName(rows.u1, key, "u1"), "テスト太郎");
  assert.equal(await decryptLegalName(rows.u2, key, "u2"), "テスト花子");
  assert.equal(await decryptLegalName(rows.u7, key, "u7"), "V1:大文字の版");
  assert.equal(rows.u3, done);
  assert.equal(rows.u4, "テスト次郎");
  assert.equal(rows.u5, "テスト四郎");
  assert.equal(rows.u6, "テスト五郎");
  // 2 回目は何も変えない（二重に暗号化しない）
  assert.equal(await encryptSeededLegalNames(d1, key), 0);
  assert.deepEqual(await names(), rows);
});

test("#524: 書き戻しは、束縛付きの UPDATE を 1 回の batch で行う", async () => {
  await insert("u1", "e2euser_a", "テスト太郎");
  await insert("u2", "e2euser_b", "テスト花子");
  const batches = [];
  const sqls = [];
  await encryptSeededLegalNames(
    {
      prepare: (sql) => {
        sqls.push(sql);
        return d1.prepare(sql);
      },
      batch: (statements) => {
        batches.push(statements.length);
        return d1.batch(statements);
      },
    },
    key,
  );
  assert.deepEqual(batches, [2]);
  for (const sql of sqls) assert.ok(!sql.includes("テスト"), sql);
});

test("#524 軽微1: v1: で始まるが暗号の形でない行があれば、何も書かずに止める", async () => {
  await insert("u1", "e2euser_a", "テスト太郎");
  await insert("u2", "e2euser_b", "v1:壊れた形");
  await assert.rejects(
    () => encryptSeededLegalNames(d1, key),
    LocalEnvironmentError,
  );
  assert.equal((await names()).u1, "テスト太郎");
});

/** 読めない暗号化済みの行がある状態で 2 段目を流し、何も書かずに失敗して、値を出さないことを確かめる */
async function assertUnreadableRowStops(stored) {
  const readable = await encryptLegalName("テスト三郎", key, "u3");
  await insert("u1", "e2euser_a", "テスト太郎");
  await insert("u2", "e2euser_b", stored);
  await insert("u3", "e2euser_c", readable);
  let batches = 0;
  const { deps } = setup({
    openBinding: async () => ({
      db: {
        prepare: (sql) => d1.prepare(sql),
        batch: (statements) => {
          batches += 1;
          return d1.batch(statements);
        },
      },
      dispose: async () => {},
    }),
  });
  await assert.rejects(
    () => runSeedFile(seedInput, deps),
    (error) => {
      assert.ok(error instanceof LocalEnvironmentError);
      assert.match(error.message, /読めない暗号化済みの本名/);
      assert.match(error.message, /npm run db:reset:local/);
      for (const secret of [stored, readable, "テスト太郎", key])
        assert.ok(!error.message.includes(secret), "値が出ている");
      return true;
    },
  );
  assert.equal(batches, 0);
  assert.deepEqual(await names(), {
    u1: "テスト太郎",
    u2: stored,
    u3: readable,
  });
}

test("#524 V1-a: 形の確かめは通るが本番の復号が拒否する壊れた値は、書き戻さず失敗にする", async () => {
  await assertUnreadableRowStops(`v1:${"A".repeat(16)}:${"A".repeat(25)}`);
});

test("#524 V1-b: 別の鍵で暗号化した値は、書き戻さず失敗にする", async () => {
  const otherKey = randomBytes(32).toString("base64url");
  await assertUnreadableRowStops(
    await encryptLegalName("テスト花子", otherKey, "u2"),
  );
});

test("#524 V1-c: 別の利用者IDで暗号化した値は、書き戻さず失敗にする", async () => {
  await assertUnreadableRowStops(
    await encryptLegalName("テスト花子", key, "u9"),
  );
});

test("#524 V2: PostgreSQL の接続の設定は、表記の大小が違っても、取り込みも DB を開くことも 0 件で拒否する", async () => {
  for (const name of [
    "DATABASE_URL",
    "database_url",
    "Database_Url",
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
    "cloudflare_hyperdrive_local_connection_string_hyperdrive",
    "Cloudflare_Hyperdrive_Local_Connection_String_Hyperdrive",
  ]) {
    const { calls, deps } = setup();
    await assert.rejects(
      () =>
        runSeedFile(
          {
            ...seedInput,
            values: {
              ...validValues,
              [name]: "postgres://localhost/example",
            },
          },
          deps,
        ),
      /PostgreSQL/,
      name,
    );
    assert.deepEqual(calls, [], name);
  }
});

test("#524 V3: 取り込みが確定した後に失敗を返したら、暗号化せず、段と入れ直しの手順を示す。値は出さない", async () => {
  for (const [environment, reset] of [
    ["development", "npm run db:reset:local"],
    ["test", "npm run db:reset:test"],
  ]) {
    await d1.prepare("DELETE FROM users").run();
    const { calls, deps } = setup({
      importSeed: async () => {
        await insert("u1", "e2euser_a", "テスト太郎");
        throw new Error(`中身 テスト太郎 ${key}`);
      },
    });
    await assert.rejects(
      () => runSeedFile({ ...seedInput, environment }, deps),
      (error) => {
        assert.ok(error instanceof LocalEnvironmentError);
        assert.match(error.message, /取り込みに失敗/);
        assert.match(error.message, /暗号化されないまま残っている可能性/);
        assert.ok(error.message.includes(reset), error.message);
        assert.ok(
          error.message.includes(
            `node scripts/db-local.ts ${environment} seed-file ${SEED}`,
          ),
        );
        assert.ok(!error.message.includes("テスト太郎"));
        assert.ok(!error.message.includes(key));
        return true;
      },
    );
    assert.deepEqual(calls, []);
  }
});

test("#524: 利用者IDが英数字以外なら、書き戻さず止める", async () => {
  await insert("a-b", "e2euser_a", "テスト太郎");
  await assert.rejects(
    () => encryptSeededLegalNames(d1, key),
    /利用者IDの形式が不正/,
  );
  assert.equal((await names())["a-b"], "テスト太郎");
});

test("#524 軽微2: 読んだあとに別の処理が更新した行は、古い値で上書きせず、失敗で止まる", async () => {
  for (const changed of ["別の架空の平文", "v1:別の処理の値"]) {
    await d1.prepare("DELETE FROM users").run();
    await insert("u1", "e2euser_a", "テスト太郎");
    await insert("u2", "e2euser_b", "テスト花子");
    await assert.rejects(
      () =>
        encryptSeededLegalNames(d1, key, async (plain, k, aad) => {
          await d1
            .prepare("UPDATE users SET legal_name = ? WHERE id = 'u2'")
            .bind(changed)
            .run();
          return encryptLegalName(plain, k, aad);
        }),
      LocalEnvironmentError,
    );
    assert.equal((await names()).u2, changed);
  }
});

// ---- 2 段目の失敗 ----

test("#524: 2 段目が失敗したら、残りうることと入れ直しの手順を示して失敗にする。鍵・名前・元のエラーの中身は出さない", async () => {
  await insert("u1", "e2euser_a", "テスト太郎");
  for (const [environment, reset] of [
    ["development", "npm run db:reset:local"],
    ["test", "npm run db:reset:test"],
  ]) {
    const { calls, deps } = setup({
      encrypt: async () => {
        throw new Error(`中身 テスト太郎 ${key}`);
      },
    });
    await assert.rejects(
      () => runSeedFile({ ...seedInput, environment }, deps),
      (error) => {
        assert.ok(error instanceof LocalEnvironmentError);
        assert.match(error.message, /暗号化されないまま残っている可能性/);
        assert.ok(error.message.includes(reset), error.message);
        assert.ok(
          error.message.includes(
            `node scripts/db-local.ts ${environment} seed-file ${SEED}`,
          ),
        );
        assert.ok(!error.message.includes("テスト太郎"));
        assert.ok(!error.message.includes(key));
        return true;
      },
    );
    assert.equal(calls.at(-1), "dispose");
  }
});

test("#524: バインディングを開けないときも、入れ直しの手順を示す", async () => {
  const { deps } = setup({
    openBinding: async () => {
      throw new Error("開けない（テスト）");
    },
  });
  await assert.rejects(
    () => runSeedFile(seedInput, deps),
    /暗号化されないまま残っている可能性/,
  );
});

test("#524: 後片付けの失敗は、成功した結果を変えず、知らせだけを出す", async (t) => {
  const errors = [];
  t.mock.method(console, "error", (text) => errors.push(text));
  const { deps } = setup({
    openBinding: async () => ({
      db: d1,
      dispose: async () => {
        throw new Error("後片付けに失敗（テスト）");
      },
    }),
  });
  await runSeedFile(seedInput, deps);
  assert.equal(errors.length, 1);
});

// ---- 実際の入口（node scripts/db-local.ts）を通した確かめ ----

const dbLocal = fileURLToPath(new URL("./db-local.ts", import.meta.url));

/** 一時の作業場所。Wrangler と docker の起動は、記録するだけにする（実行しない） */
function runEntry({
  environment = "development",
  options = [SEED],
  env = {},
  exitCode = 0,
}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "seed524-entry-"));
  const log = path.join(root, "spawned.log");
  const wranglerDir = path.join(root, "node_modules", "wrangler");
  mkdirSync(wranglerDir, { recursive: true });
  mkdirSync(path.join(root, "e2e", "seeds"), { recursive: true });
  writeFileSync(path.join(root, "package.json"), '{"name":"seed524"}');
  writeFileSync(
    path.join(wranglerDir, "package.json"),
    '{"bin":{"wrangler":"fake-wrangler.js"}}',
  );
  writeFileSync(path.join(root, SEED), "SELECT 1;");
  for (const name of ["development", "test"])
    writeFileSync(
      path.join(root, `.env.${name}`),
      Object.entries({ APP_ENV: name, PII_ENCRYPTION_KEY: key, ...env })
        .map(([k, v]) => `${k}=${v}`)
        .join("\n"),
    );
  const preload = path.join(root, "preload.mjs");
  writeFileSync(
    preload,
    `import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const real = childProcess.spawn;
childProcess.spawn = (command, args = [], options) => {
  if (!/docker/.test(command) && !String(args[0]).endsWith("fake-wrangler.js"))
    return real(command, args, options);
  appendFileSync(${JSON.stringify(log)}, JSON.stringify([command, args]) + "\\n");
  const child = new EventEmitter();
  child.stdin = { end() {} };
  setImmediate(() => child.emit("exit", ${String(exitCode)}));
  return child;
};
syncBuiltinESMExports();
`,
  );
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(preload).href,
      dbLocal,
      environment,
      "seed-file",
      ...options,
    ],
    { cwd: root, encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  const spawned = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").map(JSON.parse)
    : [];
  rmSync(root, { recursive: true, force: true });
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    spawned,
  };
}

test("#524: 入口。PostgreSQL の設定があれば、psql も Wrangler も起動しない", () => {
  const url = "postgres://localhost/example";
  const testUrl = "postgres://localhost/example_test";
  for (const [environment, env] of [
    ["development", { DATABASE_URL: url }],
    [
      "development",
      { CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: url },
    ],
    ["test", { DATABASE_URL: testUrl }],
  ]) {
    // 片方の環境の設定だけが読まれるので、両方のファイルに同じ項目を書いても結果は変わらない
    const run = runEntry({ environment, env });
    assert.equal(run.status, 1);
    assert.deepEqual(run.spawned, []);
    assert.match(run.output, /PostgreSQL/);
  }
});

test("#524 V2: 入口。表記の大小が違う PostgreSQL の設定でも、psql も Wrangler も起動しない", () => {
  const url = "postgres://localhost/example";
  for (const name of [
    "database_url",
    "cloudflare_hyperdrive_local_connection_string_hyperdrive",
  ]) {
    const run = runEntry({ env: { [name]: url } });
    assert.equal(run.status, 1, name);
    assert.deepEqual(run.spawned, [], name);
    assert.match(run.output, /PostgreSQL/, name);
  }
});

test("#524 V3: 入口。取り込みの Wrangler が失敗で終わったら、0 以外で終わり、入れ直しを案内する", () => {
  const run = runEntry({ exitCode: 1 });
  assert.equal(run.spawned.length, 1);
  assert.equal(run.status, 1);
  assert.match(run.output, /取り込みに失敗/);
  assert.match(run.output, /npm run db:reset:local/);
  assert.match(run.output, /暗号化されないまま残っている可能性/);
  assert.ok(!run.output.includes(key));
});

test("#524: 入口。環境の名前の大小違い・追加の引数・鍵なし・不正な鍵は、何も起動せず止まる", () => {
  for (const input of [
    { environment: "Development" },
    { environment: "TEST" },
    { environment: "production" },
    { options: [SEED, "--persist-to"] },
    { env: { PII_ENCRYPTION_KEY: "" } },
    { env: { PII_ENCRYPTION_KEY: "short" } },
  ]) {
    const run = runEntry(input);
    assert.equal(run.status, 1, JSON.stringify(input));
    assert.deepEqual(run.spawned, [], JSON.stringify(input));
    assert.ok(!run.output.includes(key));
  }
});

test("#524: 入口。D1 では手元の d1 execute --file を 1 回起動し、2 段目の失敗は 0 以外で終わって入れ直しを案内する", () => {
  const run = runEntry({});
  assert.equal(run.spawned.length, 1);
  assert.deepEqual(run.spawned[0][1].slice(1), [
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    ".wrangler/state/development",
    "--file",
    SEED,
  ]);
  // 一時の作業場所には D1 の結び付けが無いので、2 段目は失敗する
  assert.equal(run.status, 1);
  assert.match(run.output, /暗号化されないまま残っている可能性/);
  assert.match(run.output, /npm run db:reset:local/);
  assert.ok(!run.output.includes(key));
});
