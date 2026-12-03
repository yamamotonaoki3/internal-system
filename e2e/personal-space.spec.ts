import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { registerButton } from "./personal-space-button";
import { allowSessionCheck401 } from "./session-console";

const ORIGIN = "http://localhost:5173";
const TITLE = "自分専用の整理スペース";
const CHANNEL = "01JTE2E42000000000000000C1";
const DM = "01JTE2E42000000000000000M1";
const CASE = "01JTE2E42000000000000000X1";
const USER_A = "01JTE2E42000000000000000A1";
const CHANNEL_NAME = "[E2E_TEST] 整理するチャンネル";
const CASE_NAME = "[E2E_TEST] 整理する案件";
const FOLDER = "[E2E_TEST] 確認待ち";
const RENAMED = "[E2E_TEST] 着手予定";
const PASSWORD = "TestPass123!";

function runSeed(file: "personal-space.sql" | "personal-space-cleanup.sql") {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { cwd: process.cwd(), windowsHide: true },
      (error, output) => {
        if (error) reject(error);
        else resolve(output);
      },
    );
  });
}

async function cleanup() {
  const output = await runSeed("personal-space-cleanup.sql");
  for (const resource of [
    "items",
    "folders",
    "users",
    "departments",
    "clients",
    "cases",
    "rooms",
  ])
    expect(output).toMatch(new RegExp(`"remaining_${resource}":\\s*0\\b`));
}

async function login(page: Page, loginId: string) {
  allowSessionCheck401(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function openPersonalSpace(page: Page) {
  await page
    .getByRole("navigation", { name: "メインメニュー" })
    .getByRole("link", { name: TITLE, exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: TITLE, exact: true }),
  ).toBeVisible();
}

test.beforeAll(async () => {
  await cleanup();
  await runSeed("personal-space.sql");
});
test.afterAll(cleanup);

test("#420 2-8 AC-1・AC-2・AC-3・AC-4・AC-6・AC-7・AC-8: 3 種類を登録し、本人だけが整理・移動・解除できる", async ({
  page,
  browser,
}) => {
  await login(page, "e2euser_420_a");
  const main = page.getByRole("main");
  const entries = [
    {
      path: `/channels/${CHANNEL}`,
      label: `チャンネル「${CHANNEL_NAME}」`,
      name: CHANNEL_NAME,
    },
    {
      path: `/dms/${DM}`,
      label: "e2euser_420_bとの会話",
      name: "e2euser_420_b",
    },
    { path: `/cases/${CASE}`, label: `案件「${CASE_NAME}」`, name: CASE_NAME },
  ];
  for (const { path, label } of entries) {
    await page.goto(path);
    await registerButton(main, `${label}を整理スペースに登録`).click();
    await expect(main.getByText("登録しました", { exact: true })).toBeVisible();
  }
  await openPersonalSpace(page);
  for (const { path } of entries) {
    await main.locator(`a[href="${path}"]`).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await openPersonalSpace(page);
  }
  await page.evaluate(() => Reflect.set(window, "personalSpaceDocument", true));
  await main.getByRole("button", { name: "フォルダを作成" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "名前" }).fill(FOLDER);
  await dialog.getByRole("button", { name: "作成する" }).click();
  const caseCard = main
    .locator("li")
    .filter({ has: main.locator(`a[href="/cases/${CASE}"]`) })
    .last();
  await caseCard.getByRole("button", { name: "フォルダを変える" }).click();
  await dialog.getByLabel(FOLDER, { exact: true }).check();
  await dialog.getByRole("button", { name: "移動する" }).click();
  await expect(main.getByText("移動しました", { exact: true })).toBeVisible();
  const region = main.getByRole("region", { name: FOLDER, exact: true });
  await expect(region.locator(`a[href="/cases/${CASE}"]`)).toBeVisible();
  await region.getByRole("button", { name: "名前を変更" }).click();
  await dialog.getByRole("textbox", { name: "名前" }).fill(RENAMED);
  await dialog.getByRole("button", { name: "保存する" }).click();
  const renamed = main.getByRole("region", { name: RENAMED, exact: true });
  await expect(renamed).toBeVisible();

  const context = await browser.newContext({ baseURL: ORIGIN });
  try {
    const other = await context.newPage();
    await login(other, "e2euser_420_b");
    await openPersonalSpace(other);
    await expect(other.getByText(/まだ登録したものがありません/)).toBeVisible();
    await expect(other.getByRole("main")).not.toContainText(RENAMED);
    await expect(other.getByRole("main")).not.toContainText(CASE_NAME);

    await renamed.getByRole("button", { name: "フォルダを削除" }).click();
    await expect(dialog).toContainText("フォルダなし");
    await dialog.getByRole("button", { name: "削除する" }).click();
    const unfiled = main.getByRole("region", {
      name: "フォルダなし",
      exact: true,
    });
    await expect(unfiled.locator(`a[href="/cases/${CASE}"]`)).toBeVisible();
    expect(
      await page.evaluate(() => Reflect.get(window, "personalSpaceDocument")),
    ).toBe(true);

    await main.locator(`a[href="/channels/${CHANNEL}"]`).click();
    await registerButton(
      main,
      `チャンネル「${CHANNEL_NAME}」を整理スペースに登録`,
    ).click();
    await expect(main.getByText("登録済みです", { exact: true })).toBeVisible();

    const headers = { Origin: ORIGIN };
    expect(
      (
        await other.request.delete(
          `/api/cases/${CASE}/participants/${USER_A}`,
          { headers },
        )
      ).status(),
    ).toBe(204);
    expect(
      (
        await other.request.post("/api/auth/reauthenticate", {
          headers,
          data: { password: PASSWORD },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await other.request.post(`/api/channels/${CHANNEL}/delete`, {
          headers,
          data: { version: 1, reason: "[E2E_TEST] 整理スペースの表示確認" },
        })
      ).status(),
    ).toBe(200);
    await page.goto("/personal-space");
    await expect(
      main.getByText("閲覧できません", { exact: true }),
    ).toBeVisible();
    await expect(
      main.getByText("アーカイブされました", { exact: true }),
    ).toBeVisible();
    await expect(main).not.toContainText(CASE_NAME);
    await expect(main).not.toContainText(CHANNEL_NAME);
    await main
      .locator("li")
      .filter({ has: main.getByText("閲覧できません", { exact: true }) })
      .last()
      .getByRole("button", { name: "登録を解除" })
      .click();
    await expect(main.getByText("登録を解除しました")).toBeVisible();
  } finally {
    await context.close();
  }
});
