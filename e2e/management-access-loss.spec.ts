// #506 C-240-5: 管理画面（S-32）を開いている間に資格を失うと、中身が消えてホームへ移る。データは架空。
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import { allowConsoleError, expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const FOLDER = "[E2E_TEST] 喪失前のフォルダ";
const LOST = "共通フォルダを管理する権限がなくなったため、ホームに移りました。";
const run = promisify(execFile);

function seedFile(
  file:
    | "management-access-loss.sql"
    | "management-access-loss-cleanup.sql"
    | "management-access-loss-remove-owner.sql",
) {
  return run(
    process.execPath,
    ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
    { windowsHide: true },
  );
}

async function cleanup() {
  const { stdout } = await seedFile("management-access-loss-cleanup.sql");
  for (const result of [
    "requests",
    "folders",
    "audits",
    "sessions",
    "assignments",
    "users",
    "departments",
  ]) {
    expect(stdout).toMatch(new RegExp(`"remaining_${result}":\\s*0\\b`));
  }
}

async function login(page: Page, loginId: string): Promise<void> {
  allowSessionCheck401(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  // login.sql の架空の共通 fixture だけに使う固定値。本物の認証情報ではない。
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

// どのテストも割り当てを外すため、テストごとに入れ直す
test.beforeEach(async () => {
  await cleanup();
  await seedFile("management-access-loss.sql");
});
test.afterAll(cleanup);

// 拒否させる書き込みは、本文の無い削除にする。開発サーバー（vite と miniflare の間）は、本文を読まずに拒否した要求の
// 次の要求が失敗するため、本文のある書き込みでは、直後の資格の確かめが 500 になる（本番の動きではない）。
test("#506 C-240-5: 共通フォルダの削除の確認中にオーナーでなくなると、中身が消えてホームで知らせ、戻っても出ない", async ({
  page,
}) => {
  await login(page, "e2euser_506_owner");
  await page.getByText("部署", { exact: true }).first().click();
  await page
    .getByRole("link", { name: "共通フォルダ", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/channel-folders(?:\?|$)/);
  await page
    .getByRole("button", { name: `フォルダ「${FOLDER}」を削除`, exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: `フォルダ「${FOLDER}」を削除`,
    exact: true,
  });
  await expect(dialog).toBeVisible();

  const { stdout } = await seedFile("management-access-loss-remove-owner.sql");
  expect(stdout).toMatch(/"remaining_owner_assignments":\s*0\b/);
  allowConsoleError(
    page,
    /Failed to load resource: the server responded with a status of 403/,
    "割り当てを外した後の削除と一覧の取得は拒否される",
  );
  await dialog.getByRole("button", { name: "削除する", exact: true }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(LOST, { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("region", { name: /^フォルダ「/ })).toHaveCount(
    0,
  );

  await page.goBack();
  await expect(page).not.toHaveURL(/\/channel-folders/);
  await expect(
    page.getByRole("heading", { name: "共通フォルダ", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "フォルダを作成", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("region", { name: /^フォルダ「/ })).toHaveCount(
    0,
  );
});

test("#506 C-240-5: 申請の承認の画面（S-11）を開いている間にオーナーでなくなると、申請が消えてホームで知らせ、戻っても出ない", async ({
  page,
}) => {
  const request = "E2E_TEST_506申請";
  await login(page, "e2euser_506_owner");
  await page.goto("/channel-approvals");
  await expect(page.getByText(request, { exact: true })).toBeVisible();

  const { stdout } = await seedFile("management-access-loss-remove-owner.sql");
  expect(stdout).toMatch(/"remaining_owner_assignments":\s*0\b/);
  allowConsoleError(
    page,
    /Failed to load resource: the server responded with a status of 403/,
    "割り当てを外した後の審査一覧の取得は拒否される",
  );
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "承認済み" });

  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByText(
      "チャンネル作成を承認する権限がなくなったため、ホームに移りました。",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByText(request, { exact: true })).toHaveCount(0);

  await page.goBack();
  await expect(page).not.toHaveURL(/\/channel-approvals/);
  await expect(page.getByText(request, { exact: true })).toHaveCount(0);
});
