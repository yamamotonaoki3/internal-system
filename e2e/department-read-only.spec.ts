import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "./console-guard";
import { roomLinkName } from "./room-link";
import { allowSessionCheck401 } from "./session-console";

const run = promisify(execFile);
const NOTICE = "部署が無効のため、このチャンネルは読み取り専用です";

function seedFile(
  file: "department-read-only.sql" | "department-read-only-cleanup.sql",
) {
  return run(
    process.execPath,
    ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
    {
      windowsHide: true,
    },
  );
}

async function cleanup() {
  const { stdout } = await seedFile("department-read-only-cleanup.sql");
  for (const name of [
    "rooms",
    "messages",
    "members",
    "read_positions",
    "sessions",
    "roles",
    "audit_logs",
    "users",
    "departments",
  ])
    expect(stdout).toMatch(new RegExp(`"remaining_${name}":\\s*0\\b`));
}

test.beforeAll(async () => {
  await cleanup();
  await seedFile("department-read-only.sql");
});

test.afterAll(cleanup);

test("#154 AC-1 E-1: 無効な部署の専用・お知らせ専用チャンネルは本文と案内を表示し、投稿などの操作を隠す", async ({
  page,
}) => {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill("e2euser_154a_admin");
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  const sidebar = page.getByRole("navigation", { name: "メインメニュー" });
  // #483: 他部署の無効な部署のお知らせは、サイドバーの「他部署」の欄に「（無効）」付きで出る
  for (const [name, body, linkName] of [
    ["E2E_TEST_154a_専用", "[E2E_TEST] 154a 専用の本文", "E2E_TEST_154a_専用"],
    [
      "E2E_TEST_154a_お知らせ",
      "[E2E_TEST] 154a お知らせの本文",
      "E2E_TEST_154a_お知らせ（無効）",
    ],
  ]) {
    await sidebar.getByRole("link", { name: roomLinkName(linkName) }).click();
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await expect(page.getByText(NOTICE, { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "メッセージ" })).toHaveCount(
      0,
    );
    for (const control of [/リアクションを付ける/, /^編集$/, /^削除$/])
      await expect(page.getByRole("button", { name: control })).toHaveCount(0);
  }
});
