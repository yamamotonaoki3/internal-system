import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const ADMIN = "e2euser_info_admin";
const OWNER = "e2euser_info_owner";
const TARGET = "e2euser_info_target";
const INACTIVE = "e2euser_info_inactive";

function seedFile(file: "accounts-info.sql" | "accounts-info-cleanup.sql") {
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
  const output = await seedFile("accounts-info-cleanup.sql");
  for (const table of [
    "users",
    "departments",
    "assignments",
    "audits",
    "sessions",
  ]) {
    expect(output).toMatch(new RegExp(`"remaining_${table}":\\s*0\\b`));
  }
}

async function login(page: Page, loginId: string) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

test.beforeAll(async () => {
  await cleanup();
  await seedFile("accounts-info.sql");
});
test.afterAll(cleanup);

test("#221 AC-1・AC-2 T-36: 管理者が再認証して変更し、一覧と監査に反映する", async ({
  page,
}) => {
  await login(page, ADMIN);
  await page.goto("/accounts");
  const row = page.getByRole("row", { name: new RegExp(TARGET) });
  await row.getByRole("button", { name: "情報を変更", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "社員情報の変更" });
  const email = "e2euser_info_new@example.com";
  await dialog.getByLabel(/役職/).fill("変更後の役職");
  await dialog.getByLabel("メールアドレス", { exact: true }).fill(email);
  await dialog.getByLabel(/内線番号/).fill("999-1234");
  await dialog
    .getByRole("checkbox", {
      name: "新しいメールアドレスが会社発行のものだと確認しました",
    })
    .check();
  await dialog.getByRole("button", { name: "保存する" }).click();
  const reauth = page.getByRole("dialog", { name: "再認証" });
  await reauth.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.startsWith("/api/admin/accounts/"),
  );
  await reauth.getByRole("button", { name: "再認証", exact: true }).click();
  expect((await saved).status()).toBe(204);
  await expect(page.getByText("社員情報を変更しました")).toBeVisible();
  for (const field of ["変更後の役職", email, "999-1234"])
    await expect(row).toContainText(field);

  await page.goto("/audit-logs");
  await page.getByLabel("操作の種類").selectOption("account.info_change");
  await page.getByRole("button", { name: "絞り込む", exact: true }).click();
  const entry = page.getByRole("row").filter({ hasText: "社員情報の変更" });
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(TARGET);
  for (const field of [
    "変更後の役職",
    email,
    "999-1234",
    `${TARGET}@example.com`,
  ])
    await expect(entry).not.toContainText(field);
});

test("#221 AC-1e T-37: 無効化した社員の行に変更操作がない", async ({
  page,
}) => {
  await login(page, ADMIN);
  await page.goto("/accounts");
  const row = page.getByRole("row", { name: new RegExp(INACTIVE) });
  await expect(row).toBeVisible();
  await expect(
    row.getByRole("button", { name: "情報を変更", exact: true }),
  ).toHaveCount(0);
});

test("#221 AC-1a T-7: 部署オーナーはアカウント管理を開けない", async ({
  page,
}) => {
  await login(page, OWNER);
  await expect(
    page.getByRole("link", { name: "アカウント管理", exact: true }),
  ).toHaveCount(0);
  await page.goto("/accounts");
  await expect(
    page.getByRole("heading", { name: "ページが見つかりません" }),
  ).toBeVisible();
});
