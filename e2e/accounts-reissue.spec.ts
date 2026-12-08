import { execFile } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
import { expect, test, type WatchConsole } from "./console-guard";

// DOM と通信の本文の両方に一時パスワードがあるため、この spec では記録しない。
test.use({
  redactConsoleErrors: true,
  trace: "off",
  screenshot: "off",
  video: "off",
});

const admin = "e2euser_reissue_admin";
const target = "e2euser_reissue_target";
const displayName = "testuser_reissue_target";
const oldPassword = "TestPass123!";
const nextPassword = "Different456!";
const resource401 =
  /^Failed to load resource: the server responded with a status of 401(?: \(Unauthorized\))?$/;

function watch401(page: Page, origin: string, watchConsole: WatchConsole) {
  const errors: string[] = [];
  let expected401:
    | { method: string; path: string; responses: number; consoleErrors: number }
    | undefined;
  page.on("response", (response) => {
    if (response.status() !== 401) return;
    const url = new URL(response.url());
    if (
      expected401 &&
      url.origin === origin &&
      url.pathname === expected401.path &&
      response.request().method() === expected401.method
    ) {
      expected401.responses += 1;
    } else {
      errors.push("想定外の HTTP 401");
    }
  });
  watchConsole(page, (message) => {
    const url = URL.parse(message.location().url);
    if (
      expected401 &&
      url?.origin === origin &&
      url.pathname === expected401.path &&
      resource401.test(message.text())
    ) {
      expected401.consoleErrors += 1;
      return true;
    }
    return false;
  });

  async function expect401(
    method: "GET" | "POST",
    path: string,
    count: number,
    action: () => Promise<void>,
  ) {
    const observed = { method, path, responses: 0, consoleErrors: 0 };
    expected401 = observed;
    try {
      await action();
      await expect
        .poll(() => [observed.responses, observed.consoleErrors], {
          message: "意図した HTTP 401 の応答とコンソール通知の件数",
        })
        .toEqual([count, count]);
    } finally {
      expected401 = undefined;
    }
  }

  return { errors, expect401 };
}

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
  watchConsole,
}) => {
  if (baseURL === undefined) throw new Error("検証用の接続先がありません");
  const origin = new URL(baseURL).origin;
  const adminGuard = watch401(page, origin, watchConsole);
  const context = await browser.newContext({ baseURL });
  const employee = await context.newPage();
  const employeeGuard = watch401(employee, origin, watchConsole);
  const sessionPath = "/api/auth/session";

  try {
    await employeeGuard.expect401("GET", sessionPath, 1, () =>
      openLogin(employee),
    );
    expect(
      await signIn(employee, target, oldPassword),
      "対象の事前ログイン",
    ).toBe(200);
    const welcome = employee.getByText(`ようこそ、${displayName}さん`);
    await expect(welcome).toBeVisible();
    // Cookie を保ったまま、管理者の操作中に対象者の画面が API を定期取得するのを止める。
    await employee.goto("about:blank");

    await adminGuard.expect401("GET", sessionPath, 1, () => openLogin(page));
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

    // 保護画面での失効確認に続き、遷移先のログイン画面もセッションを取得する。
    await employeeGuard.expect401("GET", sessionPath, 2, async () => {
      const revoked = apiResponse(employee, "GET", sessionPath);
      await employee.goto("/");
      expect((await revoked).status(), "対象の旧セッション").toBe(401);
      await expect(employee).toHaveURL(/\/login$/);
      await expect(
        employee.getByRole("heading", { name: "ログイン", exact: true }),
      ).toBeVisible();
    });
    await employeeGuard.expect401("POST", "/api/auth/login", 1, async () => {
      expect(
        await signIn(employee, target, oldPassword),
        "対象の旧パスワード",
      ).toBe(401);
      await expect(
        employee.getByText("ユーザーIDまたはパスワードが違います"),
      ).toBeVisible();
    });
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
      { 管理者: adminGuard.errors, 対象者: employeeGuard.errors },
      "画面で想定外の HTTP 401 が発生していないこと",
    ).toEqual({ 管理者: [], 対象者: [] });
  }
});
