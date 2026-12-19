import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IMAGES } from "./security-check.mjs";
import { pullImage, accepted } from "./ci-check.mjs";

// 品質チェックの一時障害の再試行と最終判定の試験（F-16・C-82）。docker は実行せず、run を注入する。
// 実設定（YAML）の解析は別途行う。ここでは書式や並び順に左右されにくい最小限の文字列だけを確かめる。

const REAL_502 =
  "docker: unknown: failed to copy: httpReadSeeker: failed open: unexpected status from GET request to https://registry-1.docker.io/v2/semgrep/semgrep/blobs/sha256:abc: 502 Bad Gateway";

function fake(results) {
  const calls = [];
  const waits = [];
  const lines = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    const next = results[Math.min(calls.length - 1, results.length - 1)];
    return { status: 1, stdout: "", stderr: "", error: undefined, ...next };
  };
  const wait = async (ms) => {
    waits.push(ms);
  };
  const log = (line) => {
    lines.push(String(line));
  };
  return { deps: { run, wait, log }, calls, waits, lines };
}

const ok = { status: 0, stdout: "pulled", stderr: "" };
const fail = (stderr) => ({ status: 1, stdout: "", stderr });

test("成功すれば1回で true。docker pull に固定イメージを渡し、ウィンドウを開かず時間制限を付ける", async () => {
  const f = fake([ok]);
  assert.equal(await pullImage("semgrep", f.deps), true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].command, "docker");
  assert.deepEqual(f.calls[0].args, ["pull", IMAGES.semgrep]);
  assert.equal(f.calls[0].options.windowsHide, true);
  assert.ok(Number(f.calls[0].options.timeout) > 0);
  assert.deepEqual(f.waits, []);
});

test("secrets は gitleaks、osv は osv のイメージに対応する", async () => {
  const s = fake([ok]);
  assert.equal(await pullImage("secrets", s.deps), true);
  assert.deepEqual(s.calls[0].args, ["pull", IMAGES.gitleaks]);
  const o = fake([ok]);
  assert.equal(await pullImage("osv", o.deps), true);
  assert.deepEqual(o.calls[0].args, ["pull", IMAGES.osv]);
});

test("未知の道具は docker を呼ばずに false", async () => {
  const f = fake([ok]);
  assert.equal(await pullImage("unknown", f.deps), false);
  assert.equal(f.calls.length, 0);
});

test("実際の502は5秒・15秒待って再試行し、3回目の成功で true", async () => {
  const f = fake([fail(REAL_502), fail(REAL_502), ok]);
  assert.equal(await pullImage("semgrep", f.deps), true);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.waits, [5000, 15000]);
});

test("一時障害が続けば計3回で止めて false。生の取得ログは出さない", async () => {
  const f = fake([fail(REAL_502)]);
  assert.equal(await pullImage("semgrep", f.deps), false);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.waits, [5000, 15000]);
  const all = f.lines.join("\n");
  assert.ok(!all.includes("httpReadSeeker"));
  assert.ok(!all.includes("registry-1.docker.io"));
});

for (const [name, stderr] of [
  [
    "429",
    "toomanyrequests: You have reached your pull rate limit. 429 Too Many Requests",
  ],
  [
    "503",
    "Error response from daemon: received unexpected HTTP status: 503 Service Unavailable",
  ],
  [
    "通信障害",
    'Error response from daemon: Get "https://registry-1.docker.io/v2/": net/http: TLS handshake timeout',
  ],
]) {
  test(`一時障害（${name}）は再試行する`, async () => {
    const f = fake([fail(stderr), ok]);
    assert.equal(await pullImage("osv", f.deps), true);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.waits, [5000]);
  });
}

for (const [name, result] of [
  [
    "認証拒否",
    fail("Error response from daemon: unauthorized: authentication required"),
  ],
  [
    "存在しないイメージ",
    fail("Error response from daemon: manifest unknown: 404 Not Found"),
  ],
  [
    "ダイジェスト相違",
    fail(
      "failed commit on ref: unexpected commit digest sha256:abc, expected sha256:def: failed precondition",
    ),
  ],
  [
    "502を含むだけの名前",
    fail(
      "Error response from daemon: pull access denied for repo502, repository does not exist",
    ),
  ],
  [
    "起動不能",
    {
      status: null,
      stderr: "",
      error: Object.assign(new Error("spawn docker ENOENT"), {
        code: "ENOENT",
      }),
    },
  ],
  ["終了コードのみ", fail("")],
]) {
  test(`再試行しない：${name}`, async () => {
    const f = fake([result, ok]);
    assert.equal(await pullImage("semgrep", f.deps), false);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.waits, []);
  });
}

test("accepted：コード変更で全ジョブ成功なら合格、文書のみは app のスキップを許す", () => {
  assert.equal(accepted("success", "true", "success", "success"), true);
  assert.equal(accepted("success", "false", "skipped", "success"), true);
});

test("accepted：失敗・中止・スキップ・欠落・未知値は不合格", () => {
  const bad = [
    ["failure", "true", "success", "success"],
    ["success", "true", "failure", "success"],
    ["success", "true", "cancelled", "success"],
    ["success", "true", "skipped", "success"],
    ["success", "true", "success", "failure"],
    ["success", "false", "skipped", "skipped"],
    ["success", "false", "success", "cancelled"],
    ["skipped", "false", "skipped", "success"],
    ["success", "", "success", "success"],
    ["success", "maybe", "success", "success"],
    ["success", "true", "", "success"],
    ["success", "true", "success", "unknown"],
    ["", "", "", ""],
  ];
  for (const args of bad) {
    assert.equal(accepted(...args), false, args.join(","));
  }
});

const yml = readFileSync(
  new URL("../.github/workflows/check.yml", import.meta.url),
  "utf8",
);
const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

test("CI の配線：取得の成功後に検査、集計の引数順、fail-fast の無効化", () => {
  for (const job of ["changes:", "app:", "security:", "check:"]) {
    assert.ok(yml.includes(job), job);
  }
  assert.match(
    yml,
    /node scripts\/ci-check\.mjs pull "\$TOOL"[\s\S]*npm run "security:\$TOOL"/,
  );
  assert.ok(
    yml.includes(
      'node scripts/ci-check.mjs result "$CHANGES" "$CODE" "$APP" "$SECURITY"',
    ),
  );
  assert.equal((yml.match(/fail-fast:\s*false/g) ?? []).length, 2);
  assert.ok(yml.includes('npm run "$TASK"'));
  assert.ok(yml.includes("npm run test:safety"));
  assert.ok(yml.includes("npm run size:report"));
});

test("手元の check:app と CI の検査が対応し、test の列挙にこの試験がある", () => {
  const tasks = pkg.scripts["check:app"]
    .split("&&")
    .map((s) => s.trim().replace(/^npm (run )?/, ""))
    .filter((t) => t !== "test:safety");
  assert.deepEqual([...tasks].sort(), [
    "audit:prod",
    "deps:check",
    "dup:check",
    "format:check",
    "lint",
    "test",
    "typecheck",
  ]);
  for (const task of [...tasks, "build"]) assert.ok(yml.includes(task), task);
  for (const tool of ["semgrep", "secrets", "osv"]) {
    assert.ok(pkg.scripts[`security:${tool}`], tool);
    assert.ok(yml.includes(tool), tool);
  }
  assert.ok(pkg.scripts.test.includes("scripts/ci-check.test.mjs"));

  // matrix 直下の行リストそのものを、ローカルの検査と手書きの一覧の両方に照合する
  const appTasks = matrixList("app", "task");
  assert.equal(new Set(appTasks).size, appTasks.length, "app の重複");
  assert.deepEqual(appTasks, [...tasks, "build"].sort());
  assert.deepEqual(appTasks, [
    "audit:prod",
    "build",
    "deps:check",
    "dup:check",
    "format:check",
    "lint",
    "test",
    "typecheck",
  ]);

  const securityTools = matrixList("security", "tool");
  assert.equal(
    new Set(securityTools).size,
    securityTools.length,
    "security の重複",
  );
  assert.deepEqual(
    securityTools,
    Object.keys(pkg.scripts)
      .filter((name) => name.startsWith("security:"))
      .map((name) => name.slice("security:".length))
      .sort(),
  );
  assert.deepEqual(securityTools, ["osv", "secrets", "semgrep"]);
});

// jobs 直下のジョブ（字下げ2）の中から、strategy.matrix（字下げ6）直下のキー（字下げ8）の
// ブロックリスト（字下げ10の「- 値」）を取り出し、ソートして返す。コメント行は対象にしない
function matrixList(job, key) {
  const lines = yml.split(/\r?\n/);
  const start = lines.indexOf(`  ${job}:`);
  assert.ok(start >= 0, `ジョブ ${job} がない`);
  const next = lines.findIndex((l, i) => i > start && /^ {0,2}\S/.test(l));
  const body = lines.slice(start + 1, next < 0 ? undefined : next);
  const matrix = body.indexOf("      matrix:");
  assert.ok(matrix >= 0, `${job} に matrix がない`);
  const matrixEnd = body.findIndex((l, i) => i > matrix && /^ {0,6}\S/.test(l));
  const inMatrix = body.slice(
    matrix + 1,
    matrixEnd < 0 ? undefined : matrixEnd,
  );
  const at = inMatrix.indexOf(`        ${key}:`);
  assert.ok(at >= 0, `${job} の matrix に ${key} がない`);
  const items = [];
  for (const line of inMatrix.slice(at + 1)) {
    const m = /^ {10}- (\S+)$/.exec(line);
    if (!m) {
      assert.ok(!/^ {9,}\S/.test(line), `${job}.${key} の想定外の行: ${line}`);
      break;
    }
    items.push(m[1]);
  }
  assert.ok(items.length > 0, `${job}.${key} が空`);
  return items.sort();
}
