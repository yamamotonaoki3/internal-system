import { execFile } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { registerButton } from "./personal-space-button";
import { allowSessionCheck401 } from "./session-console";

const ORIGIN = "http://localhost:5173";
const ROOM = "/channels/01JTE2E43600000000000000C1";
const PARENT = "01JTE2E43600000000000000P1";
const OLDER = "01JTE2E4360000000000R00001";
const PARENT_FILE = "親の資料436.txt";
const OLDER_FILE = "古い返信の資料436.txt";
const MARK = "整理スペースに登録したファイル";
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

async function register(scope: Locator, topic: string) {
  const button = registerButton(scope, `${topic}を整理スペースに登録`);
  await button.click();
  await expect(
    button.locator("..").getByText("登録しました", { exact: true }),
  ).toBeVisible();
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
  await db("search-reindex");
});
test.afterAll(cleanup);

test("#436 2-8 AC-1・AC-3・AC-4・AC-6 E2E-05: 投稿や検索結果の登録から、古い返信と添付まで移動する", async ({
  page,
  browser,
}) => {
  await login(page, "e2euser_436_a");
  await page.goto(ROOM);
  const roomLog = page.getByRole("log", { name: "メッセージ一覧" });
  const parentRow = roomLog
    .locator("li")
    .filter({ has: page.getByText("親の本文436", { exact: true }) });
  await register(parentRow, "e2euser_436_aの投稿");
  await register(parentRow, PARENT_FILE);
  await parentRow.getByRole("button", { name: /返信/ }).click();
  const recent = pane(page)
    .getByRole("log", { name: "返信一覧" })
    .locator("li")
    .filter({ hasText: "返信本文436-051" });
  await register(recent, "e2euser_436_aの返信");

  const search = page.getByRole("search", { name: "メッセージの検索" });
  await search
    .getByRole("searchbox", { name: "検索する言葉" })
    .fill(OLDER_FILE);
  await search
    .getByRole("button", { name: "メッセージを検索", exact: true })
    .click();
  const result = page.getByRole("list", { name: "検索結果の一覧" });
  await register(result, OLDER_FILE);

  await openSpace(page);
  const main = page.getByRole("main");
  await expect(main.getByText("親の本文436", { exact: true })).toBeVisible();
  await expect(
    main.getByText("返信本文436-051", { exact: true }),
  ).toBeVisible();
  await main
    .getByRole("link", {
      name: `${PARENT_FILE}の添付元の投稿を開く`,
      exact: true,
    })
    .click();
  const currentPane = pane(page);
  const markedParent = currentPane
    .getByText(MARK, { exact: true })
    .locator("..");
  await expect(markedParent).toContainText(PARENT_FILE);
  await expect(markedParent.locator("../..")).toBeFocused();

  await openSpace(page);
  await main
    .getByRole("link", {
      name: `${OLDER_FILE}の添付元の投稿を開く`,
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("focus") === OLDER,
  );
  const markedReply = currentPane
    .getByText(MARK, { exact: true })
    .locator("..");
  await expect(markedReply).toContainText(OLDER_FILE);
  const oldReplyRow = currentPane.locator("li[tabindex='-1']").filter({
    has: page.getByText("返信本文436-001", { exact: true }),
  });
  await expect(oldReplyRow).toBeFocused();

  const otherContext = await browser.newContext({ baseURL: ORIGIN });
  try {
    const other = await otherContext.newPage();
    await login(other, "e2euser_436_b");
    await openSpace(other);
    await expect(other.getByText(/まだ登録したものがありません/)).toBeVisible();
    await other.goto(`${ROOM}?thread=${PARENT}`);
    const otherPane = pane(other);
    await otherPane
      .getByRole("textbox", { name: "返信", exact: true })
      .fill("[E2E_TEST] 別の利用者の新着436");
    await otherPane.getByRole("button", { name: "送信", exact: true }).click();
    await expect(
      currentPane.getByText("[E2E_TEST] 別の利用者の新着436", { exact: true }),
    ).toBeVisible();
    await expect(markedReply).toBeVisible();
  } finally {
    await otherContext.close();
  }

  await currentPane.getByRole("button", { name: "スレッドを閉じる" }).click();
  await parentRow.getByRole("button", { name: "削除", exact: true }).click();
  await page
    .getByRole("dialog", { name: "メッセージの削除" })
    .getByRole("button", { name: "削除する", exact: true })
    .click();
  const reauth = page.getByRole("dialog", { name: "再認証" });
  await reauth.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await reauth.getByRole("button", { name: "再認証", exact: true }).click();
  await expect(
    roomLog.getByText("このメッセージは削除されました"),
  ).toBeVisible();
  await openSpace(page);
  await expect(main.getByText("削除済み", { exact: true })).toHaveCount(2);
});
