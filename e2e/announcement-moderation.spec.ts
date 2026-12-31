import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { allowConsoleError, expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";
import { closeTestPages } from "./support/close-test-pages";

const CHANNEL = "/channels/01JTE2E0000000000048000003";
const THREAD = CHANNEL + "?thread=01JTE2E0000000000048000010";
const PARENT_ID = "01JTE2E0000000000048000010";
const REPLY_ID = "01JTE2E0000000000048000011";
const PARENT = "[E2E_TEST]#480 親の投稿";
const REPLY = "[E2E_TEST]#480 対象の返信";
const REMAINING = "[E2E_TEST]#480 残す返信";
const DELETED = "このメッセージは削除されました";
const REPLY_REASON = "[E2E_TEST]#480 返信を差し替えるため";
const POST_REASON = "[E2E_TEST]#480 掲示を差し替えるため";
const PASSWORD = "TestPass123!";

function seed(cleanup: boolean): Promise<string> {
  const filename = cleanup
    ? "announcement-moderation-480-cleanup.sql"
    : "announcement-moderation-480.sql";
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${filename}`],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function cleanup() {
  const output = await seed(true);
  for (const name of [
    "users",
    "departments",
    "rooms",
    "messages",
    "deletions",
    "notifications",
    "audits",
  ]) {
    expect(output).toMatch(new RegExp(`"remaining_${name}":\\s*0\\b`));
  }
}

async function login(
  page: Page,
  user: "admin" | "owner" | "reader" | "author",
) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill(`e2euser_480_${user}`);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function confirmDeletion(
  page: Page,
  reason: string,
  reauthenticate: boolean,
) {
  const dialog = page.getByRole("dialog", { name: "お知らせの投稿の削除" });
  await dialog.getByRole("textbox", { name: "理由" }).fill(reason);
  await dialog.getByRole("button", { name: "削除する" }).click();
  if (reauthenticate) {
    const reauth = page.getByRole("dialog", { name: "再認証" });
    await reauth.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
    await reauth.getByRole("button", { name: "再認証" }).click();
  }
  await expect(dialog).toBeHidden();
  await expect(page.getByText("削除しました", { exact: true })).toBeVisible();
}

test.beforeEach(async () => {
  await cleanup();
  await seed(false);
});

// 画面の定期の取得と後始末の書き込みが重ならないよう、先に画面を閉じる（#486）。
// 後始末は page に依存させずに別に登録し、画面の準備や閉じる操作が失敗しても動くようにする
test.afterEach(async ({ page }) => {
  await closeTestPages(page);
});
test.afterEach(cleanup);

test("#480 7-2 AC-3・AC-8・AC-9・AC-10: 全体管理者が親と返信を直接削除し、投稿者は理由つきの通知を開ける", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, "admin");
  await page.goto(THREAD);
  const pane = page.getByRole("region", { name: "スレッド" });
  const replies = pane.getByRole("log", { name: "返信一覧" });
  await expect(page.getByRole("button", { name: "参加する" })).toBeVisible();
  await expect(replies.getByText(REPLY)).toBeVisible();
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations.push(frame.url());
  });
  await replies
    .getByRole("listitem")
    .filter({ hasText: REPLY })
    .getByRole("button", { name: "削除" })
    .click();
  await confirmDeletion(page, REPLY_REASON, true);
  await expect(replies.getByText(DELETED, { exact: true })).toHaveCount(1);

  await page.getByRole("button", { name: "参加する" }).click();
  await expect(pane.getByRole("textbox", { name: "返信" })).toBeVisible();
  const room = page.getByRole("log", { name: "メッセージ一覧" });
  await room
    .getByRole("listitem")
    .filter({ hasText: PARENT })
    .getByRole("button", { name: "削除" })
    .click();
  await confirmDeletion(page, POST_REASON, false);
  await expect(room.getByText(DELETED, { exact: true })).toHaveCount(1);
  await expect(pane.getByText(DELETED, { exact: true })).toHaveCount(2);
  await expect(pane.getByRole("textbox", { name: "返信" })).toHaveCount(0);
  await expect(replies.getByText(REMAINING, { exact: true })).toBeVisible();
  expect(navigations).toEqual([]);

  await page
    .getByRole("button", { name: "アカウントメニュー（e2euser_480_admin）" })
    .click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await login(page, "author");
  await page.goto("/notifications");
  const notices = page.getByRole("list", { name: "通知の一覧" });
  await expect(
    notices.getByRole("button", {
      name: `お知らせの投稿が全体管理者に削除されました（理由：${REPLY_REASON}）`,
    }),
  ).toBeVisible();
  const notice = notices.getByRole("button", {
    name: `お知らせの投稿が全体管理者に削除されました（理由：${POST_REASON}）`,
  });
  await expect(notice).toBeVisible();
  await notice.click();
  await expect(page).toHaveURL(new RegExp(`${CHANNEL}$`));
  await expect(page.getByText(DELETED, { exact: true })).toBeVisible();
});

test("#480 S-07: スマートフォンのスレッド内で競合後の失敗を読み、対象を再確認できる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  allowConsoleError(
    page,
    /Failed to load resource:.*\((Conflict|Service Unavailable)\)/,
    "削除の競合と直後の取得失敗を再現するため",
  );
  await login(page, "admin");
  await page.goto(THREAD);
  const pane = page.getByRole("region", { name: "スレッド" });
  const entry = pane.getByRole("listitem").filter({ hasText: REPLY });
  let deleted = false;
  let checks = 0;
  let releaseCheck = () => {};
  const holdCheck = new Promise<void>((resolve) => {
    releaseCheck = resolve;
  });
  await page.route(`**/api/messages/${PARENT_ID}/replies**`, async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (!deleted || query.has("after") || checks++ > 0) return route.continue();
    await holdCheck;
    await route.fulfill({
      status: 503,
      json: { code: "UNAVAILABLE", message: "一時的に取得できません" },
    });
  });
  await page.route(`**/api/messages/${REPLY_ID}`, async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    deleted = true;
    await route.fulfill({
      status: 409,
      json: { code: "CONFLICT", message: "先に投稿が削除されました" },
    });
  });
  await entry.getByRole("button", { name: "削除" }).click();
  const dialog = page.getByRole("dialog", { name: "お知らせの投稿の削除" });
  await dialog.getByRole("textbox", { name: "理由" }).fill(REPLY_REASON);
  await dialog.getByRole("button", { name: "削除する" }).click();
  const reauth = page.getByRole("dialog", { name: "再認証" });
  await reauth.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await reauth.getByRole("button", { name: "再認証" }).click();
  try {
    await expect(pane.getByText("先に投稿が削除されました")).toBeVisible();
    await expect(pane.getByText("今の状態を確かめています")).toBeVisible();
  } finally {
    releaseCheck();
  }
  await expect(
    pane.getByText(/今の状態を確かめられませんでした/),
  ).toBeVisible();
  await pane.getByRole("button", { name: "もう一度確かめる" }).click();
  await expect(pane.getByText("この投稿は削除されています")).toBeVisible();
  await expect(pane.getByText(DELETED, { exact: true })).toBeVisible();
  expect(checks).toBe(2);
  await pane
    .getByRole("listitem")
    .filter({ hasText: PARENT })
    .getByRole("button", { name: "削除" })
    .click();
  await confirmDeletion(page, POST_REASON, false);
  await expect(pane.getByText("削除しました", { exact: true })).toBeVisible();
});

for (const role of ["owner", "reader"] as const) {
  test(`#480 7-2 AC-3: ${role} では他人の投稿と返信に削除を出さない`, async ({
    page,
  }) => {
    await login(page, role);
    await page.goto(THREAD);
    await expect(page.getByText(REMAINING, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "削除", exact: true }),
    ).toHaveCount(0);
  });
}
