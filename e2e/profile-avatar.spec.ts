import { execFile } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";
import { buildPng } from "../backend/test/attachment-files";

const PASSWORD = "TestPass123!";
const NAME = "画像試験の社員A";
const WRANGLER = "node_modules/wrangler/bin/wrangler.js";
const LOCAL = ["--local", "--persist-to", ".wrangler/state/test"];
const uploadKeys = new Set<string>();

function run(args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      { windowsHide: true },
      (error, stdout, stderr) => {
        if (error !== null) reject(new Error(stderr, { cause: error }));
        else resolve(stdout);
      },
    );
  });
}

const seed = (file: string) =>
  run(["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`]);
const query = (sql: string) =>
  run([WRANGLER, "d1", "execute", "DB", ...LOCAL, "--json", "--command", sql]);

async function cleanup() {
  const output = await query(
    "SELECT avatar_key FROM users WHERE login_id IN ('e2euser_avatar_a', 'e2euser_avatar_b') AND avatar_key IS NOT NULL",
  );
  const entries = JSON.parse(output) as { results: { avatar_key: string }[] }[];
  const keys = new Set([
    ...uploadKeys,
    ...entries.flatMap(({ results }) =>
      results.map(({ avatar_key }) => avatar_key),
    ),
  ]);
  for (const key of keys) {
    if (!/^avatars\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(key))
      throw new Error("テスト用アバターの保存キーの形式が不正です");
    const object = `internal-system-attachments/${key}`;
    await run([WRANGLER, "r2", "object", "delete", object, ...LOCAL]);
    await expect(
      run([WRANGLER, "r2", "object", "get", object, ...LOCAL, "--pipe"]),
    ).rejects.toThrow("The specified key does not exist.");
    await query(
      `DELETE FROM avatar_cleanup_queue WHERE storage_key = '${key}'`,
    );
  }
  uploadKeys.clear();
  const remaining = await seed("profile-avatar-cleanup.sql");
  for (const column of ["users", "departments", "sessions", "audits"]) {
    expect(remaining).toMatch(new RegExp(`"remaining_${column}":\\s*0\\b`));
  }
}

async function login(page: Page, id: string) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(id);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function expectImage(locator: Locator) {
  await expect
    .poll(() => locator.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
}

test.beforeAll(async () => {
  await cleanup();
  await seed("profile-avatar.sql");
});
test.afterAll(cleanup);

test("#141 AC-1〜AC-5: 設定した画像をヘッダーと別の社員のカードに表示し、再認証して削除する", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, "e2euser_avatar_a");
  const header = page.getByRole("button", {
    name: `アカウントメニュー（${NAME}）`,
  });
  await header.click();
  await page.getByRole("link", { name: "プロフィール設定" }).click();
  const main = page.getByRole("main");
  const picker = main.getByLabel("アバター画像を選ぶ");
  await page.evaluate(() => {
    document.documentElement.dataset.avatarE2e = "active";
  });
  const uploaded = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/me/avatar") &&
      response.request().method() === "PUT",
  );
  await picker.setInputFiles({
    name: "test.png",
    mimeType: "image/png",
    buffer: Buffer.from(await buildPng()),
  });
  const result = await uploaded;
  expect(result.status()).toBe(200);
  const { avatarVersion } = (await result.json()) as { avatarVersion: string };
  uploadKeys.add(`avatars/${avatarVersion}`);
  const avatar = main.getByRole("img", { name: NAME });
  await expectImage(avatar);
  await expectImage(header.locator("img"));
  await expect(page.locator("html")).toHaveAttribute(
    "data-avatar-e2e",
    "active",
  );

  const other = await browser.newContext({
    baseURL,
    viewport: { width: 1280, height: 800 },
  });
  try {
    const reader = await other.newPage();
    const errors: string[] = [];
    reader.on("pageerror", (error) => errors.push(error.message));
    reader.on("console", (message) => {
      if (
        message.type() === "error" &&
        !/Failed to load resource: the server responded with a status of 401/.test(
          message.text(),
        )
      )
        errors.push(message.text());
    });
    await login(reader, "e2euser_avatar_b");
    await reader.getByRole("link", { name: "社員一覧", exact: true }).click();
    await reader.getByRole("button", { name: NAME, exact: true }).click();
    await expectImage(
      reader.locator("[popover]:popover-open").getByRole("img", { name: NAME }),
    );
    expect(errors).toEqual([]);
  } finally {
    await other.close();
  }

  const src = await avatar.getAttribute("src");
  if (src === null) throw new Error("画像URLが設定されていません");
  await picker.setInputFiles({
    name: "test.gif",
    mimeType: "image/gif",
    buffer: Buffer.from("GIF89a"),
  });
  await expect(
    main.getByText("JPEG・PNG・WebP の画像を選んでください"),
  ).toBeVisible();
  await expect(avatar).toHaveAttribute("src", src);
  await main.getByRole("button", { name: "アバター画像を削除" }).click();
  const dialog = page.getByRole("dialog", {
    name: "再認証",
  });
  await expect(
    dialog.getByRole("heading", { name: "アバター画像の削除の再認証" }),
  ).toBeVisible();
  await dialog.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "再認証", exact: true }).click();
  await expect(main.getByText("アバター画像を削除しました")).toBeVisible();
  await expect(avatar).toHaveCount(0);
  await expect(header).toHaveText("画");
  await expect(page.locator("html")).toHaveAttribute(
    "data-avatar-e2e",
    "active",
  );
});
