// #464 AC-1・AC-4・AC-5。検証専用のアカウントを発行し、前後に対象のシードと発行結果を消す。
import { execFile } from "node:child_process";
import type { BrowserContext } from "@playwright/test";
import { expect, test as guardedTest } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const BASE_URL = "http://localhost:5173";
const LOGIN_ID = "e2euser_account_464";
const DEPARTMENT = "[E2E_TEST]アカウント発行部";

type AuthState = Awaited<ReturnType<BrowserContext["storageState"]>>;
type Seed =
  "accounts.sql" | "accounts-cleanup.sql" | "accounts-create-remaining.sql";

function seedFile(file: Seed) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function cleanup() {
  await seedFile("accounts-cleanup.sql");
  const output = await seedFile("accounts-create-remaining.sql");
  expect(output).toMatch(/"remaining_users":\s*0\b/);
  expect(output).toMatch(/"remaining_departments":\s*0\b/);
}

const test = guardedTest.extend<object, { authState: AuthState }>({
  authState: [
    async ({ browser }, use) => {
      // beforeAll が認証状態を要求する時点で、シードを入れてからログインする。
      await cleanup();
      await seedFile("accounts.sql");
      const context = await browser.newContext({ baseURL: BASE_URL });
      let authState: AuthState;
      try {
        const page = await context.newPage();
        allowSessionCheck401(page);
        await page.goto("/login");
        await page
          .getByLabel("ユーザーID", { exact: true })
          .fill("e2euser_account_admin");
        await page
          .getByLabel("パスワード", { exact: true })
          .fill("TestPass123!");
        const login = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/api/auth/login" &&
            response.request().method() === "POST",
        );
        await page
          .getByRole("button", { name: "ログイン", exact: true })
          .click();
        expect((await login).status()).toBe(200);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(
          "ホーム",
        );
        authState = await context.storageState();
      } finally {
        await context.close();
      }
      await use(authState);
    },
    { scope: "worker" },
  ],
  storageState: async ({ authState }, use) => {
    await use(authState);
  },
});

test.beforeAll(({ authState }) => {
  expect(authState.cookies.some(({ name }) => name === "__Host-session")).toBe(
    true,
  );
});
test.afterAll(cleanup);

test("#464 AC-1・AC-4・AC-5: キャンセルの確認、キーボードでのコピー、続けて登録から一覧へ戻る", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: BASE_URL,
  });
  await page.goto("/accounts");
  await expect(
    page.getByRole("heading", { name: "アカウント管理" }),
  ).toBeVisible();
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await page.getByRole("link", { name: "新規登録" }).click();

  const id = page.getByRole("textbox", { name: "社員ID" });
  const cancel = page.getByRole("button", { name: "キャンセル" });
  await id.fill(LOGIN_ID);
  await cancel.click();
  const dialog = page.getByRole("dialog", { name: /入力した内容は失われます/ });
  await dialog.getByRole("button", { name: "編集を続ける" }).click();
  await expect(cancel).toBeFocused();
  await expect(id).toHaveValue(LOGIN_ID);
  await page.getByRole("textbox", { name: "本名" }).fill("testuser_464_name");
  await page
    .getByRole("textbox", { name: "メールアドレス" })
    .fill(`${LOGIN_ID}@example.com`);
  await page
    .getByRole("combobox", { name: "所属部署" })
    .selectOption({ label: DEPARTMENT });
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "登録する" }).click();

  const complete = page.getByRole("heading", { name: "登録が完了しました" });
  await expect(complete).toBeFocused();
  const passwordRow = page
    .getByText("初期パスワード", { exact: true })
    .locator("xpath=following-sibling::dd[1]");
  const password = (await passwordRow.innerText()).trim();
  expect(password.length).toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "初期パスワードをコピー" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText(/コピーしました/);
  const copied = await page.evaluate(async (expected) => {
    const matches = (await navigator.clipboard.readText()) === expected;
    await navigator.clipboard.writeText("");
    return matches;
  }, password);
  expect(copied).toBe(true);

  await page.getByRole("button", { name: "続けて登録" }).click();
  await expect(id).toBeFocused();
  for (const name of [
    "社員ID",
    "本名",
    "表示名",
    "メールアドレス",
    "内線番号（任意）",
    "役職（任意）",
  ]) {
    await expect(page.getByRole("textbox", { name })).toHaveValue("");
  }
  await expect(page.getByRole("combobox", { name: "所属部署" })).toHaveValue(
    "",
  );
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  const retained = await page.evaluate(
    (value) =>
      document.body.innerText.includes(value) ||
      JSON.stringify({ ...localStorage, ...sessionStorage }).includes(value),
    password,
  );
  expect(retained).toBe(false);
  await cancel.click();
  await expect(page).toHaveURL(/\/accounts$/);
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: new RegExp(LOGIN_ID) }),
  ).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
});
