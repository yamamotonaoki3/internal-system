import { execFile } from "node:child_process";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const CHANNEL = "[E2E_TEST]240参加中";
const PARTNER = "[E2E_TEST]240利用者B";
const CHANNEL_PATH = "/channels/01JTE2E2400000000000000C01";
const DM_PATH = "/dms/01JTE2E2400000000000000M01";

function seedFile(file: "unread-summary.sql" | "unread-summary-cleanup.sql") {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function removeSeeds() {
  const output = await seedFile("unread-summary-cleanup.sql");
  const counters = [...output.matchAll(/"remaining_\w+":\s*(\d+)/g)];
  expect(counters).toHaveLength(13);
  for (const counter of counters) expect(counter[1], counter[0]).toBe("0");
}

test.beforeAll(async () => {
  await removeSeeds();
  await seedFile("unread-summary.sql");
});

test.afterAll(removeSeeds);

test("#240 AC-1-a/b/d・AC-2-e T-39/40/41: 通知で部屋の未読を見る、開いて既読にする、残りを一括既読にする", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill("e2euser_240_a");
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  const bell = page.getByRole("banner").getByRole("link", { name: /^通知/ });
  const list = page.getByRole("list", { name: "未読のチャンネル・DM" });
  const sidebar = page.getByRole("navigation", { name: "メインメニュー" });
  const sidebarDm = sidebar.locator(`a[href="${DM_PATH}"]`);
  await expect(sidebarDm).toHaveAccessibleName(/未読 1件/);
  await page
    .locator("html")
    .evaluate((element) =>
      element.setAttribute("data-test-unread-summary", "open"),
    );
  await bell.click();

  const channel = list.locator(`a[href="${CHANNEL_PATH}"]`);
  const dm = list.locator(`a[href="${DM_PATH}"]`);
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(channel).toContainText(CHANNEL);
  await expect(channel).toHaveAccessibleName(/未読 1件/);
  await expect(dm).toContainText(PARTNER);
  for (const name of [
    "[E2E_TEST]240公開非参加",
    "[E2E_TEST]240アーカイブ済み",
    "[E2E_TEST]240利用者C",
    "[E2E_TEST]240利用者D",
  ])
    await expect(list.getByText(name)).toHaveCount(0);

  await channel.click();
  await expect(page).toHaveURL(new RegExp(`${CHANNEL_PATH}$`));
  await expect(
    sidebar.getByRole("link", { name: CHANNEL, exact: true }),
  ).toBeVisible();
  await bell.click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(dm).toBeVisible();
  await expect(channel).toHaveCount(0);

  await page.getByRole("button", { name: "すべて既読にする" }).click();
  await expect(list).toHaveCount(0);
  await expect(sidebarDm).toHaveAccessibleName(PARTNER);
  await expect(page.locator("html")).toHaveAttribute(
    "data-test-unread-summary",
    "open",
  );
});
