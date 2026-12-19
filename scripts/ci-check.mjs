// 品質チェックの CI 用の補助（F-16・C-82）。Node の標準だけを使う。
// 使い方：
//   node scripts/ci-check.mjs pull <semgrep|secrets|osv>
//     固定したイメージを docker pull する。一時障害だけを 5 秒・15 秒後に再試行し、計 3 回まで。生の取得ログは出さない。
//   node scripts/ci-check.mjs result <changes> <code> <app> <security>
//     各ジョブの結果から、必須チェック check の合否を決める。
// 未知の引数や個数の違いは、終了コード 1 で失敗にする。
import { spawnSync } from "node:child_process";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { IMAGES } from "./security-check.mjs";

/** 道具の名前とイメージの対応（Map にして、プロトタイプのキーを拾わない） */
const TOOL_IMAGES = new Map([
  ["semgrep", IMAGES.semgrep],
  ["secrets", IMAGES.gitleaks],
  ["osv", IMAGES.osv],
]);

/** 再試行までの待ち時間。要素数 + 1 が最大の試行回数（計 3 回） */
const DELAYS = [5000, 15000];

/** 1 回の docker pull の制限時間 */
const PULL_TIMEOUT_MS = 10 * 60 * 1000;

/** 再試行しない失敗（認証拒否・存在しないイメージ・ダイジェストの相違など）。一時障害の判定より優先する */
const PERMANENT =
  /unauthorized|denied|forbidden|manifest unknown|not found|does not exist|digest|invalid reference/i;

/**
 * 一時障害。HTTP の標準の形（番号と理由句）と、ステータスの文脈に限る。
 * URL やイメージ名の中の数字だけでは一致しない。
 */
const TRANSIENT = [
  /(?<![\w/.-])(?:429 Too Many Requests|500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out)\b/i,
  /\bHTTP status(?: code)?:? (?:429|5\d\d)(?![\w/.-])/i,
  /\btoomanyrequests\b/i,
  /\b(?:TLS handshake timeout|i\/o timeout|connection reset by peer|connection refused|no such host|Client\.Timeout exceeded|unexpected EOF)\b/i,
];

/** 失敗した取得が、再試行してよい一時障害か。起動できない場合や理由が分からない場合は再試行しない */
export function isTransient(result) {
  if (result.error !== undefined && result.error !== null) return false;
  const stderr = String(result.stderr ?? "");
  if (PERMANENT.test(stderr)) return false;
  return TRANSIENT.some((pattern) => pattern.test(stderr));
}

function succeeded(result) {
  return (
    (result.error === undefined || result.error === null) && result.status === 0
  );
}

/** 固定したイメージを取得する。成功なら true、失敗なら false */
export async function pullImage(tool, { run, wait, log } = {}) {
  const exec = run ?? spawnSync;
  const pause = wait ?? ((ms) => sleep(ms));
  const write = log ?? ((line) => console.error(line));
  const image = typeof tool === "string" ? TOOL_IMAGES.get(tool) : undefined;
  if (image === undefined) {
    write(`未知の道具です：${String(tool)}（semgrep・secrets・osv のどれか）`);
    return false;
  }
  for (let attempt = 0; attempt <= DELAYS.length; attempt += 1) {
    const result = exec("docker", ["pull", image], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: PULL_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (succeeded(result)) {
      write(`${tool} のイメージを取得しました（${String(attempt + 1)} 回目）`);
      return true;
    }
    if (!isTransient(result) || attempt === DELAYS.length) {
      write(
        `${tool} のイメージを取得できませんでした（${String(attempt + 1)} 回目。再試行の対象外か上限です）。このジョブを手動で再実行するか、原因を確かめてください`,
      );
      return false;
    }
    const ms = DELAYS[attempt];
    write(
      `${tool} のイメージの取得で一時障害がありました。${String(ms / 1000)} 秒後に再試行します`,
    );
    await pause(ms);
  }
  return false;
}

/** 必須チェック check の合否。文書のみ（code=false）のときだけ app のスキップを許す */
export function accepted(changes, code, app, security) {
  if (changes !== "success" || security !== "success") return false;
  if (code === "true") return app === "success";
  if (code === "false") return app === "skipped";
  return false;
}

const USAGE =
  "使い方：node scripts/ci-check.mjs pull <semgrep|secrets|osv> | result <changes> <code> <app> <security>";

/** CLI の本体。終了コードを返す */
export async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "pull" && rest.length === 1) {
    return (await pullImage(rest[0])) ? 0 : 1;
  }
  if (command === "result" && rest.length === 4) {
    const ok = accepted(rest[0], rest[1], rest[2], rest[3]);
    console.log(
      `changes=${rest[0]} code=${rest[1]} app=${rest[2]} security=${rest[3]} → ${ok ? "合格" : "不合格"}`,
    );
    return ok ? 0 : 1;
  }
  console.error(USAGE);
  return 1;
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(entry)).href
) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch {
    console.error("ci-check の実行に失敗しました");
    process.exitCode = 1;
  }
}
