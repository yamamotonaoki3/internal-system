import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { allowConsoleError, expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const TEST_PASSWORD = "TestPass123!";
const PURGE_ROOM = "01JTE2E0000000000000049805";
const RACE_ROOM = "01JTE2E0000000000000049806";
const LINK_ROOM = "01JTE2E0000000000000049807";
const PURGE_CHANNEL = "E2E_TEST_498_pub";
const RACE_CHANNEL = "E2E_TEST_498_race";

function loadSeed(file: "channel-purge.sql" | "channel-purge-cleanup.sql") {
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
  const output = await loadSeed("channel-purge-cleanup.sql");
  const rows = [...output.matchAll(/"remaining_\w+":\s*(\d+)/g)];
  expect(rows).toHaveLength(22);
  expect(rows.map((row) => Number(row[1]))).toEqual(Array(22).fill(0));
}

async function login(page: Page, loginId: string) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function reauthenticate(page: Page) {
  const dialog = page.getByRole("dialog", { name: "再認証" });
  await dialog.getByLabel("パスワード", { exact: true }).fill(TEST_PASSWORD);
  await dialog.getByRole("button", { name: "再認証", exact: true }).click();
}

function purgeDialog(page: Page, channel: string) {
  return page.getByRole("dialog", {
    name: `チャンネル「${channel}」を削除しますか`,
  });
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  await cleanup();
  await loadSeed("channel-purge.sql");
});
test.afterAll(cleanup);

test("#498 2-6 AC-7・AC-8（AC-1・AC-2・AC-5）: 削除を完了すると操作者に届き、参加者のリンクは削除済みになる", async ({
  page,
  browser,
  baseURL,
  watchConsole,
}) => {
  await login(page, "e2euser_498_admin");
  await page.goto("/archive");
  const button = page.getByRole("button", {
    name: `チャンネル「${PURGE_CHANNEL}」を削除`,
  });
  await button.click();
  const dialog = purgeDialog(page, PURGE_CHANNEL);
  const submit = dialog.getByRole("button", { name: "削除", exact: true });
  await submit.click();
  await expect(dialog.getByText("削除の理由を入力してください")).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "理由" })
    .fill("[E2E_TEST]#498 統合のため");
  const accepted = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/admin/channels/${PURGE_ROOM}/purge`,
  );
  await submit.click();
  await reauthenticate(page);
  expect((await accepted).status()).toBe(202);
  await expect(page.getByText(/削除を始めました/)).toBeVisible();
  await expect(
    page.getByRole("row").filter({ hasText: PURGE_CHANNEL }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("row").filter({ hasText: RACE_CHANNEL }),
  ).toBeVisible();
  await page.getByRole("banner").getByRole("link", { name: /^通知/ }).click();
  await expect(
    page.getByText("アーカイブしたチャンネルの削除が完了しました"),
  ).toBeVisible();
  const context = await browser.newContext({ baseURL });
  try {
    const member = await context.newPage();
    watchConsole(member);
    await login(member, "e2euser_498_member");
    await member.goto("/notifications");
    const notice = member.getByRole("button", {
      name: /アーカイブされました.*（削除済み）/,
    });
    await expect(notice).toBeVisible();
    await notice.click();
    await expect(
      member.getByText("このチャンネルは削除済みです"),
    ).toBeVisible();
    await expect(member).toHaveURL(/\/notifications$/);

    await member.goto("/personal-space");
    await expect(member.getByText("削除済み", { exact: true })).toBeVisible();
    await member.getByRole("button", { name: /登録を解除/ }).click();
    await expect(member.getByText("登録を解除しました")).toBeVisible();
    await expect(member.getByText("削除済み", { exact: true })).toHaveCount(0);

    await member.goto(`/channels/${LINK_ROOM}`);
    const [linked] = await Promise.all([
      context.waitForEvent("page"),
      member.getByRole("link", { name: "削除対象のチャンネル" }).click(),
    ]);
    allowConsoleError(
      linked,
      /Failed to load resource: the server responded with a status of 404/,
      "削除済みを開く詳細の応答が 404 CHANNEL_DELETED のため",
    );
    watchConsole(linked);
    await expect(linked).toHaveURL(new RegExp(`/channels/${PURGE_ROOM}$`));
    await expect(
      linked.getByText("このチャンネルは削除済みです"),
    ).toBeVisible();
    await expect(
      linked.getByRole("link", { name: "チャンネル一覧へ戻る" }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test("#498 2-6 AC-8（AC-3）: ダイアログを開いた後に先に復元されたチャンネルは削除しない", async ({
  page,
  browser,
  baseURL,
}) => {
  const ownerContext = await browser.newContext({ baseURL });
  const owner = await ownerContext.newPage();
  try {
    await login(page, "e2euser_498_admin");
    await login(owner, "e2euser_498_owner");
    await page.goto("/archive");
    await page
      .getByRole("button", { name: `チャンネル「${RACE_CHANNEL}」を削除` })
      .click();
    const dialog = purgeDialog(page, RACE_CHANNEL);
    await dialog
      .getByRole("textbox", { name: "理由" })
      .fill("[E2E_TEST]#498 競合の確認");

    await owner.goto("/archive");
    const row = owner.getByRole("row").filter({ hasText: RACE_CHANNEL });
    await expect(row.getByRole("button", { name: /を削除/ })).toHaveCount(0);
    await row.getByRole("button", { name: "復元" }).click();
    await owner
      .getByRole("dialog", {
        name: `チャンネル「${RACE_CHANNEL}」を復元しますか`,
      })
      .getByRole("button", { name: "復元" })
      .click();
    await reauthenticate(owner);
    await expect(
      owner.getByText(`チャンネル「${RACE_CHANNEL}」を復元しました`),
    ).toBeVisible();

    allowConsoleError(
      page,
      /Failed to load resource: the server responded with a status of 409/,
      "先に復元された部屋への削除要求は競合として拒否されるため",
    );
    await dialog.getByRole("button", { name: "削除", exact: true }).click();
    await reauthenticate(page);
    await expect(
      dialog.getByText("復元されたため削除しませんでした"),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(
      page.getByRole("row").filter({ hasText: RACE_CHANNEL }),
    ).toHaveCount(0);
    await owner.goto(`/channels/${RACE_ROOM}`);
    await expect(
      owner.getByText("[E2E_TEST]#498 復元後も残る投稿"),
    ).toBeVisible();
  } finally {
    await ownerContext.close();
  }
});
