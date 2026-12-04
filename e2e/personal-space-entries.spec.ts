import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const ROOM = "/channels/01JTE2E43600000000000000C1";
const PARENT_FILE = "親の資料436.txt";
const OLDER_FILE = "古い返信の資料436.txt";
const PASSWORD = "TestPass123!";

function db(...args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", ...args],
      { windowsHide: true },
      (error, output) => (error ? reject(error) : resolve(output)),
    );
  });
}

async function cleanup() {
  const output = await db(
    "seed-file",
    "e2e/seeds/personal-space-entries-cleanup.sql",
  );
  for (const table of [
    "items",
    "folders",
    "search",
    "messages",
    "attachments",
    "rooms",
    "users",
    "departments",
  ]) {
    expect(output).toMatch(new RegExp(`"remaining_${table}":\\s*0\\b`));
  }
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

async function openSpace(page: Page) {
  await page
    .getByRole("navigation", { name: "メインメニュー" })
    .getByRole("link", { name: "自分専用の整理スペース", exact: true })
    .click();
}

const pane = (page: Page) => page.getByRole("region", { name: "スレッド" });

test.beforeAll(async () => {
  await cleanup();
  await db("seed-file", "e2e/seeds/personal-space-entries.sql");
});
test.afterAll(cleanup);

test("#450 AC-1・AC-3・AC-6: 古い返信を手動で表示し、整理スペースで旧種類の登録を解除する", async ({
  page,
}) => {
  await login(page, "e2euser_436_a");
  await page.goto(ROOM);
  const log = page.getByRole("log", { name: "メッセージ一覧" });
  const parent = log.locator("li").filter({
    has: page.getByText("親の本文436", { exact: true }),
  });
  await expect(parent.getByRole("link", { name: PARENT_FILE })).toBeVisible();
  await expect(
    parent.getByRole("button", { name: /整理スペースに登録/ }),
  ).toHaveCount(0);

  await parent.getByRole("button", { name: /返信/ }).click();
  const replies = pane(page).getByRole("log", { name: "返信一覧" });
  await expect(
    replies.getByText("返信本文436-051", { exact: true }),
  ).toBeVisible();
  const olderBody = replies.getByText("返信本文436-001", { exact: true });
  await expect(olderBody).toHaveCount(0);
  await pane(page).getByRole("button", { name: "以前の返信を表示" }).click();
  await expect(olderBody).toBeVisible();
  await expect(replies.getByRole("link", { name: OLDER_FILE })).toBeVisible();
  await expect(
    pane(page).getByRole("button", { name: /整理スペースに登録/ }),
  ).toHaveCount(0);
  await pane(page).getByRole("button", { name: "スレッドを閉じる" }).click();

  await openSpace(page);
  const main = page.getByRole("main");
  const notice = main.getByText("この種類は登録できなくなりました", {
    exact: true,
  });
  await expect(notice).toHaveCount(2);
  for (const kind of ["メッセージ", "ファイル"]) {
    const label = page.getByText(`［${kind}］`, { exact: true });
    const card = main.getByRole("listitem").filter({ has: label });
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("link")).toHaveCount(0);
    await card
      .getByRole("button", { name: `登録できなくなった${kind}の登録を解除` })
      .click();
    await expect(card).toHaveCount(0);
  }
  await expect(notice).toHaveCount(0);
  await expect(main.getByText("登録を解除しました")).toBeVisible();
});
