import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import { expect, test as guardedTest } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const MEMBER = "E2Eステータス440社員";
const DEPARTMENT = "01JTE2E44000000000000000D1";
const MARKER = "statusRefresh440";

// 既存のコンソール監視が付くオーナー用 page も、独立したコンテキストに置く。
const test = guardedTest.extend({
  context: async ({ browser, baseURL }, use) => {
    const context = await browser.newContext({ baseURL });
    try {
      await use(context);
    } finally {
      await context.close();
    }
  },
});

function runSeed(file: "status-refresh.sql" | "status-refresh-cleanup.sql") {
  return promisify(execFile)(
    process.execPath,
    ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
    { windowsHide: true },
  );
}

async function cleanup() {
  const { stdout } = await runSeed("status-refresh-cleanup.sql");
  for (const resource of [
    "users",
    "departments",
    "sessions",
    "roles",
    "audits",
  ])
    expect(stdout).toMatch(new RegExp(`"remaining_${resource}":\\s*0\\b`));
}

async function login(page: Page, loginId: string) {
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

test.beforeAll(async () => {
  await cleanup();
  await runSeed("status-refresh.sql");
});

test.afterAll(cleanup);

test("#440 AC-4（AC-1・AC-2）社員の変更はオーナーの一覧に、代理設定は社員のヘッダーに再読み込みなしで届く", async ({
  page: owner,
  browser,
  baseURL,
}) => {
  test.setTimeout(150_000);
  allowSessionCheck401(owner);
  const memberContext = await browser.newContext({ baseURL });
  const employee = await memberContext.newPage();
  // page フィクスチャ外の社員の画面でも、未ログイン時のセッション確認だけ除いて監視する。
  const employeeErrors: string[] = [];
  employee.on("console", (message) => {
    if (message.type() !== "error") return;
    const expected401 =
      message.location().url.endsWith("/api/auth/session") &&
      /status of 401/.test(message.text());
    if (!expected401) employeeErrors.push(message.text());
  });
  employee.on("pageerror", (error) => employeeErrors.push(String(error)));

  try {
    await login(owner, "e2euser_status440_owner");
    await login(employee, "e2euser_status440_member");
    await owner.getByRole("link", { name: "社員一覧", exact: true }).click();
    const main = owner.getByRole("main");
    await main.getByLabel("部署").selectOption(DEPARTMENT);
    const row = main.getByRole("row", { name: new RegExp(MEMBER) });
    const status = employee
      .getByRole("banner")
      .getByRole("button", { name: /^ステータス：/ });
    await expect(row).toContainText("在席");
    await expect(status).toContainText("在席");
    await Promise.all(
      [owner, employee].map((page) =>
        page.evaluate((marker) => Reflect.set(window, marker, true), MARKER),
      ),
    );

    await status.click();
    await employee
      .locator("[popover]:popover-open")
      .getByRole("button", { name: "外出" })
      .click();
    await expect(row).toContainText("外出", { timeout: 40_000 });
    expect(
      await owner.evaluate((marker) => Reflect.get(window, marker), MARKER),
    ).toBe(true);

    await row.getByRole("button", { name: "ステータスを代理設定" }).click();
    const dialog = owner.getByRole("dialog", { name: "ステータスの代理設定" });
    await dialog.getByRole("radio", { name: "会議中" }).check();
    await dialog.getByRole("button", { name: "設定する" }).click();
    await expect(row).toContainText("会議中");
    await expect(status).toContainText("会議中", { timeout: 40_000 });
    expect(
      await employee.evaluate((marker) => Reflect.get(window, marker), MARKER),
    ).toBe(true);
    expect(
      employeeErrors,
      "社員の画面のコンソールのエラー・処理されなかった例外",
    ).toEqual([]);
  } finally {
    await memberContext.close();
  }
});
