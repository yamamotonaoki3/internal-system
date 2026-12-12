import { execFile } from "node:child_process";
import { expect, test } from "./console-guard";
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
  ]) {
    expect(output).toMatch(new RegExp(`"remaining_${key}":\\s*0\\b`));
  }
}

test.beforeAll(async () => {
  await cleanup();
  await fixture("department-deactivation.sql");
});
test.afterAll(cleanup);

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
  await nav.getByRole("link", { name: announcementName, exact: true }).click();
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
