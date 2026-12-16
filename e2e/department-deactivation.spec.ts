import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { roomLinkName } from "./room-link";
import { allowSessionCheck401 } from "./session-console";

const departmentName = "[E2E_TEST]部署154";
const announcementName = "[E2E_TEST]部署154のお知らせ";
const departmentId = "01JTE2E0000000000015400002";
const announcementId = "01JTE2E0000000000015400004";
const emergencyRequestId = "01JTE2E0000000000015400012";
const password = "TestPass123!";

function fixture(
  file: "department-deactivation.sql" | "department-deactivation-cleanup.sql",
) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { cwd: process.cwd(), windowsHide: true },
      (error, output) => (error ? reject(error) : resolve(output)),
    );
  });
}

async function cleanup() {
  const output = await fixture("department-deactivation-cleanup.sql");
  for (const key of [
    "read_positions",
    "audit_logs",
    "sessions",
    "message_change_requests",
    "emergency_deletion_requests",
    "channel_members",
    "messages",
    "channels",
    "rooms",
    "user_role_assignments",
    "users",
    "departments",
    "154c_notifications",
    "154c_request_departments",
    "154c_requests",
    "154c_case_departments",
    "154c_cases",
    "154c_clients",
    "154c_read_positions",
    "154c_channel_members",
    "154c_channels",
    "154c_rooms",
    "154c_audit_logs",
    "154c_sessions",
    "154c_roles",
    "154c_users",
    "154c_departments",
  ]) {
    expect(output).toMatch(new RegExp(`"remaining_${key}":\\s*0\\b`));
  }
}

test.beforeAll(async () => {
  await cleanup();
  await fixture("department-deactivation.sql");
});
test.afterAll(cleanup);

async function signIn(page: Page, loginId: string) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(password);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

test("#154 2-1 AC-14・7-2 AC-7⑦: 部署を無効化し、お知らせは読み取れ、緊急削除の申請は無効になる", async ({
  page,
}) => {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill("e2euser_154_admin");
  await page.getByLabel("パスワード", { exact: true }).fill(password);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  const nav = page.getByRole("navigation", { name: "メインメニュー" });
  await nav.locator("summary", { hasText: /^部署$/ }).click();
  await nav.getByRole("link", { name: "部署管理", exact: true }).click();
  const row = page.getByRole("row").filter({
    has: page.getByText(departmentName, { exact: true }),
  });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: `${departmentName}を無効化` }).click();
  const dialog = page.getByRole("dialog", { name: "部署の無効化" });
  await expect(dialog.getByText("所属している社員：0人")).toBeVisible();
  await expect(dialog.getByText("オーナー：引き継ぎ済み")).toBeVisible();
  await expect(
    dialog.getByText("付け替えが必要な案件・申請：0件"),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "無効にする" }).click();

  const identity = page.getByRole("dialog", { name: "再認証" });
  await identity.getByLabel("パスワード", { exact: true }).fill(password);
  const operation = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith(`/api/admin/departments/${departmentId}/deactivate`) &&
      response.request().method() === "POST",
  );
  await identity.getByRole("button", { name: "再認証", exact: true }).click();
  expect((await operation).status()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(
    row.getByRole("cell", { name: "無効", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "部署を無効にしました" }),
  ).toBeVisible();

  const detail = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/channels/${announcementId}`) &&
      response.request().method() === "GET",
  );
  // #483: 他部署のお知らせは「他部署」の欄に移り、無効にした部署は、再読み込みなしで「（無効）」が付く
  const announcementLink = nav
    .getByText("他部署", { exact: true })
    .locator("..")
    .getByRole("link", { name: roomLinkName(`${announcementName}（無効）`) });
  await announcementLink.click();
  const response = await detail;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ readOnly: true });
  await expect(
    page.getByText("[E2E_TEST]部署154のお知らせ本文", { exact: true }),
  ).toBeVisible();

  await page.goto("/emergency-deletion-requests");
  const voidRequests = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === "GET" &&
      url.pathname === "/api/emergency-deletion-requests" &&
      url.searchParams.get("status") === "void"
    );
  });
  await page.getByLabel("状態", { exact: true }).selectOption("void");
  const listed = await voidRequests;
  expect(listed.status()).toBe(200);
  expect(await listed.json()).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ id: emergencyRequestId, status: "void" }),
    ]),
  });
  const request = page
    .getByRole("row")
    .filter({ hasText: "[E2E_TEST]部署154の申請理由" });
  await expect(
    request.getByRole("cell", { name: "無効", exact: true }),
  ).toBeVisible();
});

test("#154 AC-1・5-3 AC-9: 案件・申請を付け替えて部署を無効化し、通知から審査一覧を開く", async ({
  page,
  browser,
  baseURL,
  watchConsole,
}) => {
  const source = "[E2E_TEST]部署154c付け替え元";
  const request = "[E2E_TEST]付け替え対象の申請154c";
  await signIn(page, "e2euser_154_admin");
  const nav = page.getByRole("navigation", { name: "メインメニュー" });
  await nav.locator("summary", { hasText: /^部署$/ }).click();
  await nav.getByRole("link", { name: "部署管理", exact: true }).click();
  const row = page
    .getByRole("row")
    .filter({ has: page.getByText(source, { exact: true }) });
  await row.getByRole("button", { name: `${source}を無効化` }).click();
  const dialog = page.getByRole("dialog", { name: "部署の無効化" });
  await expect(
    dialog.getByRole("button", { name: "無効にする" }),
  ).toBeDisabled();
  await expect(dialog.getByText(request, { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("[E2E_TEST]付け替え対象の案件154c", { exact: true }),
  ).toBeVisible();
  await dialog
    .getByLabel("一括の付け替え先")
    .selectOption({ label: "[E2E_TEST]部署154c付け替え先" });
  await dialog.getByRole("button", { name: "2件を付け替える" }).click();
  const reauth = page.getByRole("dialog", { name: "再認証" });
  await reauth.getByLabel("パスワード", { exact: true }).fill(password);
  await reauth.getByRole("button", { name: "再認証", exact: true }).click();
  await expect(
    dialog.getByText("担当部署を付け替えました（案件 1 件・申請 1 件）"),
  ).toBeVisible();
  await expect(
    dialog.getByText("付け替えが必要な案件・申請：0件"),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "無効にする" }).click();
  await expect(
    row.getByRole("cell", { name: "無効", exact: true }),
  ).toBeVisible();

  const reviewer = await browser.newContext({ baseURL });
  try {
    const reviewerPage = await reviewer.newPage();
    watchConsole(reviewerPage);
    await signIn(reviewerPage, "e2euser_154c_owner");
    await reviewerPage
      .getByRole("banner")
      .getByRole("link", { name: /^通知/ })
      .click();
    await reviewerPage
      .getByRole("button", {
        name: /担当部署の付け替えで、審査する案件の作成の申請が届きました/,
      })
      .click();
    await expect(reviewerPage).toHaveURL(/\/case-approvals$/);
    await expect(
      reviewerPage.getByText(request, { exact: true }),
    ).toBeVisible();
  } finally {
    await reviewer.close();
  }
});
