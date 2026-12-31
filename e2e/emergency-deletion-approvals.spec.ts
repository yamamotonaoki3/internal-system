import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";
import { closeTestPages } from "./support/close-test-pages";

const password = "TestPass123!";
const ownHeading = "自分の緊急削除の申請";
const reviewHeading = "緊急削除の申請";
const approvalReason = "[E2E_TEST]#482 承認用の理由";
const rejectionReason = "[E2E_TEST]#482 却下用の理由";
const rejectedMessage = "[E2E_TEST]#482 申請の理由を補足してください";
type Role = "admin" | "owner";

function prepare(fixture: string) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${fixture}.sql`],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function cleanup() {
  const result = await prepare("announcement-moderation-482-cleanup");
  for (const field of [
    "users",
    "departments",
    "rooms",
    "channels",
    "memberships",
    "roles",
    "sessions",
    "messages",
    "requests",
    "change_requests",
    "notifications",
    "audits",
    "read_positions",
    "thread_positions",
    "search_documents",
  ])
    expect(result).toMatch(new RegExp(`"remaining_${field}":\\s*0\\b`));
}

async function login(page: Page, role: Role) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill(`e2euser_482_${role}`);
  await page.getByLabel("パスワード", { exact: true }).fill(password);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function logout(page: Page, role: Role) {
  await page
    .getByRole("button", { name: `アカウントメニュー（e2euser_482_${role}）` })
    .click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
}

async function reauthenticate(page: Page, title: string) {
  const dialog = page.getByRole("dialog", { name: "再認証" });
  await expect(dialog.getByRole("heading", { name: title })).toBeVisible();
  await dialog.getByLabel("パスワード", { exact: true }).fill(password);
  await dialog.getByRole("button", { name: "再認証", exact: true }).click();
}

function requestRow(page: Page, reason: string) {
  return page.getByRole("row").filter({ hasText: reason });
}

async function openFromApprovalsMenu(page: Page, label: string) {
  const menu = page.getByRole("navigation", { name: "メインメニュー" });
  await menu
    .locator("summary")
    .filter({ hasText: /^承認$/ })
    .click();
  await menu.getByRole("link", { name: label, exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await cleanup();
  await prepare("announcement-moderation-482");
  await prepare("emergency-deletion-approvals");
});
// 画面の定期の取得と後始末の書き込みが重ならないよう、先に画面を閉じる（#486）。
// 後始末は page に依存させずに別に登録し、画面の準備や閉じる操作が失敗しても動くようにする
test.afterEach(async ({ page }) => {
  await closeTestPages(page);
});
test.afterEach(cleanup);

test("#482 7-2 AC-7: 管理メニューから返信の削除を承認すると一覧の状態と返信に反映される", async ({
  page,
}) => {
  await login(page, "admin");
  await openFromApprovalsMenu(page, reviewHeading);
  await expect(
    page.getByRole("heading", { name: reviewHeading, exact: true }),
  ).toBeVisible();
  const row = requestRow(page, approvalReason);
  const approve = row.getByRole("button", { name: /承認.*e2euser_482_owner/ });
  await approve.click();
  await page
    .getByRole("dialog", { name: "再認証" })
    .getByRole("button", { name: "キャンセル" })
    .click();
  await expect(approve).toBeFocused();
  await approve.click();
  await reauthenticate(page, "緊急削除の承認の再認証");
  const result = page.getByRole("status").filter({ hasText: "承認しました" });
  await expect(result).toBeFocused();
  await expect(row).toHaveCount(0);
  await page.getByLabel("状態", { exact: true }).selectOption("approved");
  await expect(row.getByText("削除されました", { exact: true })).toBeVisible();
  await row.getByRole("link", { name: "投稿を開く" }).click();
  await expect(page).toHaveURL(
    /thread=01JTE2E0000000000048200010&reply=01JTE2E0000000000048200159$/,
  );
  await expect(
    page
      .getByRole("region", { name: "スレッド" })
      .getByText("このメッセージは削除されました"),
  ).toBeVisible();
});

test("#482 7-2 AC-7・3-4 AC-4: 却下理由を申請者が通知の移動先で確かめる", async ({
  page,
}) => {
  await login(page, "admin");
  await openFromApprovalsMenu(page, reviewHeading);
  const row = requestRow(page, rejectionReason);
  await row.getByRole("button", { name: /却下.*e2euser_482_owner/ }).click();
  const reason = page.getByRole("dialog", { name: "却下の理由" });
  await reason.getByLabel("理由", { exact: true }).fill(rejectedMessage);
  await reason.getByRole("button", { name: "却下する", exact: true }).click();
  await reauthenticate(page, "緊急削除の却下の再認証");
  await expect(
    page.getByRole("status").filter({ hasText: "却下しました" }),
  ).toBeFocused();
  await expect(row).toHaveCount(0);
  await logout(page, "admin");
  await login(page, "owner");
  await page.goto("/notifications");
  await page
    .getByRole("button", { name: /緊急削除の申請が却下されました/ })
    .click();
  await expect(page).toHaveURL(
    /\/emergency-deletion-requests\?view=mine&status=rejected$/,
  );
  await expect(page.getByRole("heading", { name: ownHeading })).toBeVisible();
  await expect(page.getByLabel("状態", { exact: true })).toHaveValue(
    "rejected",
  );
  await expect(row.getByText(rejectedMessage, { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: "投稿を開く" })).toBeVisible();
  await expect(row.getByRole("button", { name: /承認|却下/ })).toHaveCount(0);
});

test("#482 AC-3: オーナーは管理メニューと申請中の詳細から本人用の一覧を開ける", async ({
  page,
}) => {
  await login(page, "owner");
  await openFromApprovalsMenu(page, ownHeading);
  await expect(page.getByRole("heading", { name: ownHeading })).toBeVisible();
  await requestRow(page, approvalReason)
    .getByRole("link", { name: "投稿を開く" })
    .click();
  const reply = page
    .getByRole("region", { name: "スレッド" })
    .getByRole("listitem")
    .filter({ hasText: "[E2E_TEST]#482 返信59" });
  await reply.getByRole("button", { name: "緊急削除が申請中です" }).click();
  await reply.getByRole("link", { name: "自分の申請の一覧" }).click();
  await expect(page).toHaveURL(/\/emergency-deletion-requests\?view=mine$/);
  await expect(page.getByRole("heading", { name: ownHeading })).toBeVisible();
});
