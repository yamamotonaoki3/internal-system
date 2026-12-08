import { execFile } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

// DOM と通信の本文の両方に一時パスワードがあるため、この spec では記録しない。
test.use({ trace: "off", screenshot: "off", video: "off" });

const admin = "e2euser_reissue_admin";
const target = "e2euser_reissue_target";
const displayName = "testuser_reissue_target";
const oldPassword = "TestPass123!";
const nextPassword = "Different456!";
const authorizedFailure =
  /^Failed to load resource: the server responded with a status of 401\b/;

function seed(file: "accounts-reissue.sql" | "accounts-reissue-cleanup.sql") {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { windowsHide: true },
      (error, output) => (error ? reject(error) : resolve(output)),
    );
  });
}

async function cleanup() {
  const output = await seed("accounts-reissue-cleanup.sql");
  const results = [...output.matchAll(/"(remaining_\w+)":\s*(\d+)/g)].map(
    (match) => [match[1], Number(match[2])],
  );
  expect(Object.fromEntries(results)).toEqual({
    remaining_users: 0,
    remaining_departments: 0,
    remaining_channels: 0,
    remaining_rooms: 0,
    remaining_sessions: 0,
  });
}

test.beforeAll(async () => {
  await cleanup();
  await seed("accounts-reissue.sql");
});
test.afterAll(cleanup);

function apiResponse(page: Page, method: string, path: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === method &&
      new URL(response.url()).pathname === path,
  );
}

async function openLogin(page: Page) {
  const session = apiResponse(page, "GET", "/api/auth/session");
  await page.goto("/login");
  expect((await session).status(), "未ログインのセッション取得").toBe(401);
  await expect(
    page.getByRole("heading", { name: "ログイン", exact: true }),
  ).toBeVisible();
}

async function fillPassword(field: Locator, value: string) {
  // Playwright の入力操作のエラーに、一時パスワードが記録されないようにする。
  await field.evaluate((element, password) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (setter === undefined) throw new Error("入力欄を操作できません");
    setter.call(element, password);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

async function signIn(page: Page, loginId: string, password: string) {
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await fillPassword(page.getByLabel("パスワード", { exact: true }), password);
  const response = apiResponse(page, "POST", "/api/auth/login");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  return (await response).status();
}

test("#127 AC-1f・1h・AC-2: 再発行の結果を一度だけ表示し、旧セッションを失効させ、次のログインで変更を求める", async ({
  page,
  browser,
  baseURL,
}) => {
  allowSessionCheck401(page);
  const unexpectedAdmin401: string[] = [];
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() === 401 && path !== "/api/auth/session") {
      unexpectedAdmin401.push(path);
    }
  });
  const context = await browser.newContext({ baseURL });
  const employee = await context.newPage();
  const errors: string[] = [];
  let observingRevocation = false;
  employee.on("console", (message) => {
    if (message.type() !== "error") return;
    const url = message.location().url;
    const path = URL.canParse(url) ? new URL(url).pathname : "発生元なし";
    // 失効の直後は、対象者の共通レイアウトが既読や通知も取得しうる。
    const expectedRequest =
      path === "/api/auth/session" ||
      path === "/api/auth/login" ||
      (observingRevocation &&
        (path === "/api/me/notifications/unread-count" ||
          path === "/api/me/unread"));
    if (authorizedFailure.test(message.text()) && expectedRequest) return;
    // コンソールの本文には値が含まれうるため、種別と HTTP ステータスだけを残す。
    const status = /status of (\d{3})\b/.exec(message.text())?.[1];
    errors.push(`コンソール ${status ?? "HTTP 応答以外"} ${path}`);
  });
  employee.on("pageerror", (error) => {
    errors.push(`未処理の例外 ${error.name}`);
  });

  try {
    await openLogin(employee);
    expect(
      await signIn(employee, target, oldPassword),
      "対象の事前ログイン",
    ).toBe(200);
    const welcome = employee.getByText(`ようこそ、${displayName}さん`);
    await expect(welcome).toBeVisible();

    await openLogin(page);
    expect(await signIn(page, admin, oldPassword), "管理者のログイン").toBe(
      200,
    );
    await expect(page).toHaveURL(/\/$/);
    await page.goto("/accounts");
    const row = page.getByRole("row", { name: new RegExp(target) });
    await row
      .getByRole("button", { name: `${target}のパスワードを再発行` })
      .click();
    const dialog = page.getByRole("dialog", { name: "パスワードの再発行" });
    await expect(dialog).toContainText(displayName);
    await expect(dialog.locator("input")).toHaveCount(0);
    await dialog.getByRole("button", { name: "再発行する" }).click();
    const reauth = page.getByRole("dialog", { name: "再認証" });
    await fillPassword(
      reauth.getByLabel("パスワード", { exact: true }),
      oldPassword,
    );
    const reissued = apiResponse(
      page,
      "POST",
      "/api/admin/accounts/01JTE2E1270000000000000A02/password-reissue",
    );
    observingRevocation = true;
    await reauth.getByRole("button", { name: "再認証", exact: true }).click();
    const response = await reissued;
    expect(response.status(), "再発行の応答").toBe(200);
    await expect
      .poll(
        () =>
          dialog
            .getByRole("heading", { name: "パスワードを再発行しました" })
            .isVisible(),
        { message: "再発行完了の見出し" },
      )
      .toBe(true);
    const field = dialog
      .locator("dt")
      .filter({ hasText: "初期パスワード" })
      .locator("+ dd > code");
    await expect
      .poll(() => field.count(), { message: "一時パスワードの欄" })
      .toBe(1);
    const initialPassword = await field.textContent();
    expect(Boolean(initialPassword), "一時パスワードの有無").toBe(true);
    if (!initialPassword) throw new Error("一時パスワードの欄が空です");
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "パスワードを再発行しました" }),
    ).toBeVisible();
    await expect(page.getByText("初期パスワード", { exact: true })).toHaveCount(
      0,
    );
    expect(
      (await page.locator("body").textContent())?.includes(initialPassword),
    ).toBe(false);

    const revoked = apiResponse(employee, "GET", "/api/auth/session");
    await employee.reload();
    expect((await revoked).status(), "対象の旧セッション").toBe(401);
    await expect(employee).toHaveURL(/\/login$/);
    expect(
      await signIn(employee, target, oldPassword),
      "対象の旧パスワード",
    ).toBe(401);
    await expect(
      employee.getByText("ユーザーIDまたはパスワードが違います"),
    ).toBeVisible();
    observingRevocation = false;
    expect(
      await signIn(employee, target, initialPassword),
      "一時パスワードでのログイン",
    ).toBe(200);
    await expect(
      employee.getByRole("heading", { name: "パスワードの変更が必要です" }),
    ).toBeVisible();
    await expect(employee.getByRole("navigation")).toHaveCount(0);

    await fillPassword(
      employee.getByLabel("現在のパスワード", { exact: true }),
      initialPassword,
    );
    await employee
      .getByLabel("新しいパスワード", { exact: true })
      .fill(nextPassword);
    await employee
      .getByLabel("新しいパスワード（確認）", { exact: true })
      .fill(nextPassword);
    const changed = apiResponse(employee, "PUT", "/api/me/password");
    await employee
      .getByRole("button", { name: "パスワードを変更", exact: true })
      .click();
    expect((await changed).ok(), "初回のパスワード変更").toBe(true);
    await expect(welcome).toBeVisible();
  } finally {
    // 失敗時のアクセシビリティスナップショットに、管理者の画面の値を含めない。
    try {
      await page.close();
    } finally {
      await context.close();
    }
    expect(
      errors,
      "対象の画面での予期しないコンソールエラーと未処理の例外",
    ).toEqual([]);
    expect(unexpectedAdmin401, "管理者の画面での予期しない401").toEqual([]);
  }
});
