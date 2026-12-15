// シードの流し込みと本名の暗号化（#524）。アプリは暗号化した値（ADR-0013）しか読めないため、E2E 用のシードが平文で入れた本名を、本番と同じ関数で暗号化する。
// scripts/db-local.ts は読み込むと実行されるため、判定・暗号化をここに切り出してテストできるようにする。
//
// 手元の D1（development・test）だけを対象に、2 段で行う：①取り込み（wrangler d1 execute --local --file）
// ②暗号化（Wrangler の D1 バインディングで平文の行を読み、束縛付きの UPDATE を batch で書き戻す）。
// ①が確定の後に失敗を返したときや②が失敗したときは、手元の DB に架空のテスト用の名前が平文で残りうる。そのときは作り直して入れ直す。
import {
  decryptLegalName,
  encryptLegalName,
  isValidPiiKey,
} from "../backend/src/lib/pii-crypto.ts";
import {
  LocalEnvironmentError,
  localStatePath,
  type LocalEnvironment,
} from "./local-env.ts";

/** テスト用の利用者（testuser_・e2euser_）の本名の行。GLOB は大小を区別し、`_` を文字どおりに扱う */
const TEST_USERS_QUERY =
  "SELECT id, legal_name FROM users WHERE login_id GLOB 'e2euser_*' OR login_id GLOB 'testuser_*'";
/** 暗号化済みの本名の接頭辞。平文かどうかの判定は、ここだけで行う（大小を区別する） */
const ENCRYPTED_PREFIX = "v1:";
const SEED_FILE = /^e2e\/seeds\/[A-Za-z0-9_-]+\.sql$/;
const POSTGRES_SETTINGS = [
  "DATABASE_URL",
  "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
];
const RESET_COMMAND = {
  development: "npm run db:reset:local",
  test: "npm run db:reset:test",
};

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

export type SeedBinding = { db: D1Database; dispose(): Promise<void> };

export type SeedFileDeps = {
  importSeed(environment: LocalEnvironment, file: string): Promise<void>;
  openBinding(environment: LocalEnvironment): Promise<SeedBinding>;
  /** 本番と同じ暗号化（既定）。テストで差し替えるための口 */
  encrypt?: typeof encryptLegalName;
};

/** Wrangler の D1 バインディング（reindex と同じ保存先）。remote の結び付けは使わない */
export async function openLocalBinding(
  environment: LocalEnvironment,
): Promise<SeedBinding> {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    persist: { path: `${localStatePath(environment)}/v3` },
    // 値は db-local.ts が読み込み済み。ここでは .env 系を読まない
    envFiles: [],
    remoteBindings: false,
  });
  return { db: proxy.env.DB, dispose: () => proxy.dispose() };
}

/**
 * `node scripts/db-local.ts <環境> seed-file <e2e/seeds/…sql>` の本体。
 * 入口で、環境・引数・ファイル名・接続先の種類（D1 以外は拒否）・鍵を確かめてから、取り込みと暗号化を行う。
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
  const retry = `架空のテスト用の名前が暗号化されないまま残っている可能性があります。\`${RESET_COMMAND[environment]}\` で作り直してから、\`node scripts/db-local.ts ${environment} seed-file ${file}\` で入れ直してください。`;
  try {
    await deps.importSeed(environment, file);
  } catch {
    // Wrangler は DB に確定した後でも失敗を返しうるので、確定していないとは言わない
    throw new LocalEnvironmentError(
      `シードの取り込みに失敗しました。取り込みが確定したかは分かりません。\n${retry}`,
    );
  }
  try {
    const count = await encryptThroughBinding(environment, key, deps);
    if (count > 0)
      console.log(`テスト用の利用者の本名を暗号化しました：${String(count)}件`);
  } catch (error) {
    // 自分で作った理由だけを出す。ほかのエラーの中身は、値を含みうるので出さない
    const reason =
      error instanceof LocalEnvironmentError
        ? error.message
        : "本名の暗号化に失敗しました。";
    throw new LocalEnvironmentError(`${reason}\n${retry}`);
  }
}

async function encryptThroughBinding(
  environment: LocalEnvironment,
  key: string,
  deps: SeedFileDeps,
): Promise<number> {
  const binding = await deps.openBinding(environment);
  try {
    return await encryptSeededLegalNames(binding.db, key, deps.encrypt);
  } finally {
    // 後片付けの失敗は、書き込みの結果を変えない。知らせだけを出す
    await binding.dispose().catch(() => {
      console.error("D1 の後片付けに失敗しました。");
    });
  }
}

/** 入口の確かめ：環境・引数・ファイル名・接続先の種類（D1 以外は拒否）・鍵。取り込みの前に行う */
function validateSeedRequest(input: {
  environment: string | undefined;
  options: string[];
  values: Record<string, string | undefined>;
}): { environment: LocalEnvironment; file: string; key: string } {
  const { environment, options, values } = input;
  assertLocalSeedEnvironment(environment, options.slice(1));
  const file = options[0] ?? "";
  if (options.length !== 1 || !SEED_FILE.test(file))
    throw new LocalEnvironmentError(
      "seed-file は e2e/seeds/ の下の SQL ファイルを1つだけ指定できます。",
    );
  // Windows の環境変数は大小を区別しないので、表記の違う名前も同じ設定として拒否する
  if (
    Object.keys(values).some((name) =>
      POSTGRES_SETTINGS.includes(name.toUpperCase()),
    )
  )
    throw new LocalEnvironmentError(
      "seed-file は手元の D1 だけに流せます（PostgreSQL の接続の設定がある環境には流しません）。",
    );
  const key = values.PII_ENCRYPTION_KEY;
  if (key === undefined || !isValidPiiKey(key))
    throw new LocalEnvironmentError(
      `PII_ENCRYPTION_KEY を .env.${environment} に設定してください（値は表示しません）。`,
    );
  return { environment: environment as LocalEnvironment, file, key };
}

/**
 * 平文の本名を暗号化して書き戻し、件数を返す。書き戻しは、読んだ時点の値を条件にした束縛付きの UPDATE を 1 回の batch で行う。
 * 変更の件数が 1 でない文があれば（別の処理が先に更新した）、失敗にする。
 */
export async function encryptSeededLegalNames(
  db: Pick<D1Database, "prepare" | "batch">,
  key: string,
  encrypt: typeof encryptLegalName = encryptLegalName,
): Promise<number> {
  const { results } = await db
    .prepare(TEST_USERS_QUERY)
    .all<{ id: string; legal_name: string }>();
  const plainRows = [];
  for (const row of results) {
    if (row.legal_name.startsWith(ENCRYPTED_PREFIX)) {
      // 暗号化済みの行は触らない。ただし、アプリが読めないもの（壊れた形・鍵や利用者 ID の違い）を成功として扱わない
      try {
        await decryptLegalName(row.legal_name, key, row.id);
      } catch {
        throw new LocalEnvironmentError(
          "今の鍵と利用者IDで読めない暗号化済みの本名の行があります（値は表示しません）。",
        );
      }
      continue;
    }
    if (!/^[A-Za-z0-9]+$/.test(row.id))
      throw new LocalEnvironmentError("利用者IDの形式が不正です。");
    plainRows.push(row);
  }
  if (plainRows.length === 0) return 0;
  const statements = [];
  for (const { id, legal_name } of plainRows)
    statements.push(
      db
        .prepare(
          "UPDATE users SET legal_name = ? WHERE id = ? AND legal_name = ?",
        )
        .bind(await encrypt(legal_name, key, id), id, legal_name),
    );
  const written = await db.batch(statements);
  if (written.some(({ meta }) => meta.changes !== 1))
    throw new LocalEnvironmentError(
      "本名の書き戻しの前に、行が別の処理で更新されました。",
    );
  return plainRows.length;
}
