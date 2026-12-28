// DB 操作は選択した環境の接続先と保存先だけに向ける。
import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { generateArgs } from "./db-generate-args.ts";
import { openLocalBinding, runSeedFile } from "./seed-legal-names.ts";
import {
  applyLocalEnvironment,
  loadLocalEnvironment,
  localStatePath,
  LocalEnvironmentError,
  type LocalEnvironment,
} from "./local-env.ts";

const [environment, operation, ...options] = process.argv.slice(2);
const run = (command: string, args: string[], input?: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
      windowsHide: true,
      env: process.env,
    });
    if (input !== undefined) child.stdin?.end(input);
    child.on("error", () =>
      reject(new Error("DB の道具を起動できません（値は表示しません）。")),
    );
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(
            new Error(`DB 操作に失敗しました（終了コード ${String(code)}）。`),
          ),
    );
  });

async function main(): Promise<void> {
  const values = loadLocalEnvironment(environment as LocalEnvironment);
  applyLocalEnvironment(values);
  console.log(`環境：${environment}`);
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    name: string;
  };
  const postgres = Boolean(values.DATABASE_URL);
  const moduleBin = (name: string, binName = name): string => {
    const dir = path.resolve("node_modules", name);
    const data = JSON.parse(
      readFileSync(path.join(dir, "package.json"), "utf8"),
    ) as {
      bin: string | Record<string, string>;
    };
    const bin = typeof data.bin === "string" ? data.bin : data.bin[binName];
    return path.join(dir, bin);
  };
  const wrangler = (args: string[]) =>
    run(process.execPath, [moduleBin("wrangler"), ...args]);
  const drizzle = (args: string[]) =>
    run(process.execPath, [moduleBin("drizzle-kit"), ...args]);
  const compose = (args: string[], input?: string) =>
    run(
      process.platform === "win32" ? "docker.exe" : "docker",
      [
        "compose",
        "--env-file",
        `.env.${environment}`,
        "-p",
        environment === "test" ? `${pkg.name}-test` : pkg.name,
        ...args,
      ],
      input,
    );
  const psql = (args: string[], input?: string) =>
    compose(
      ["exec", "-T", "db", "psql", "-v", "ON_ERROR_STOP=1", ...args],
      input,
    );
  if (operation === "generate") return drizzle(generateArgs(options));
  // E2E 用のシードは、e2e/seeds/ の下の SQL だけを、選択した環境の保存先へ流す
  if (operation === "seed-file")
    // 手元の D1 だけ。取り込みの後に本名を暗号化する（#524。PostgreSQL・追加の引数・不正な鍵は、取り込みの前に拒否する）
    return runSeedFile(
      { environment, options, values },
      {
        importSeed: (target, file) =>
          wrangler([
            "d1",
            "execute",
            "DB",
            "--local",
            "--persist-to",
            localStatePath(target),
            "--file",
            file,
          ]),
        openBinding: openLocalBinding,
      },
    );
  if (options.length)
    throw new LocalEnvironmentError("DB 操作に追加の引数は指定できません。");
  if (postgres) {
    if (operation === "migrate") return drizzle(["migrate"]);
    if (operation === "seed")
      return psql([], readFileSync("backend/db/seeds/seed.sql", "utf8"));
    if (operation === "cleanup")
      return psql([], readFileSync("backend/db/seeds/cleanup.sql", "utf8"));
    if (operation === "reset") {
      await psql([
        "-c",
        "DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;",
      ]);
      await drizzle(["migrate"]);
      return psql([], readFileSync("backend/db/seeds/seed.sql", "utf8"));
    }
  } else {
    const persist = [
      "--persist-to",
      localStatePath(environment as LocalEnvironment),
    ];
    if (operation === "migrate")
      return wrangler([
        "d1",
        "migrations",
        "apply",
        "DB",
        "--local",
        ...persist,
      ]);
    if (operation === "seed")
      return wrangler([
        "d1",
        "execute",
        "DB",
        "--local",
        ...persist,
        "--file",
        "backend/db/seeds/seed.sql",
      ]);
    if (operation === "cleanup")
      return wrangler([
        "d1",
        "execute",
        "DB",
        "--local",
        ...persist,
        "--file",
        "backend/db/seeds/cleanup.sql",
      ]);
    if (operation === "reset") {
      rmSync(
        path.join(localStatePath(environment as LocalEnvironment), "v3", "d1"),
        {
          recursive: true,
          force: true,
        },
      );
      await wrangler([
        "d1",
        "migrations",
        "apply",
        "DB",
        "--local",
        ...persist,
      ]);
      return wrangler([
        "d1",
        "execute",
        "DB",
        "--local",
        ...persist,
        "--file",
        "backend/db/seeds/seed.sql",
      ]);
    }
  }
  throw new Error("DB 操作の名前が不正です。");
}

/** 検索の索引の登録（#155）。手元の D1 だけ。追加の引数（Cloudflare 上の DB を指す指定を含む）と postgres の環境は拒否する */
async function searchReindex(): Promise<void> {
  const values = loadLocalEnvironment(environment as LocalEnvironment);
  applyLocalEnvironment(values);
  console.log(`環境：${environment}`);
  if (options.length)
    throw new LocalEnvironmentError("DB 操作に追加の引数は指定できません。");
  if (values.DATABASE_URL)
    throw new LocalEnvironmentError(
      "search-reindex は D1 の手元の環境だけで使えます。",
    );
  const { reindexLocalSearch } = await import("./search-reindex-local.ts");
  await reindexLocalSearch(environment as LocalEnvironment);
}

(operation === "search-reindex" ? searchReindex() : main()).catch((error) => {
  console.error(
    error instanceof LocalEnvironmentError
      ? error.message
      : "DB 操作に失敗しました（値は表示しません）。",
  );
  process.exitCode = 1;
});
