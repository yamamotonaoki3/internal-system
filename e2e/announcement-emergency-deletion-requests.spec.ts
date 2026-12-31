import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";
import { closeTestPages } from "./support/close-test-pages";

const channel = "/channels/01JTE2E0000000000048200003";
const parentId = "01JTE2E0000000000048200010";
const oldReplyId = "01JTE2E0000000000048200101";
const thread = `${channel}?thread=${parentId}`;
const password = "TestPass123!";
const reason = "[E2E_TEST]#482 掲載内容を確認するため";
const marked = "緊急削除が申請中です";
const latestReply = "[E2E_TEST]#482 返信60";
const oldReply = "[E2E_TEST]#482 返信01";
type Role = "owner" | "admin" | "reader" | "author";

function applyFixture(cleanup: boolean): Promise<string> {
  const suffix = cleanup ? "-cleanup" : "";
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [
        "scripts/db-local.ts",
        "test",
        "seed-file",
        `e2e/seeds/announcement-moderation-482${suffix}.sql`,
      ],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function cleanup() {
  const result = await applyFixture(true);
  for (const name of [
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
  ]) {
    expect(result).toMatch(new RegExp(`"remaining_${name}":\\s*0\\b`));
  }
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

const pane = (page: Page) => page.getByRole("region", { name: "スレッド" });
const row = (page: Page, text: string) =>
  pane(page).getByRole("listitem").filter({ hasText: text });

async function submitRequest(page: Page) {
  await row(page, latestReply)
    .getByRole("button", { name: /投稿の緊急削除を申請$/ })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "お知らせの投稿の緊急削除を申請",
  });
  await expect(
    dialog.getByText(/個人名や機密は書かないでください/),
  ).toBeVisible();
  await dialog.getByRole("textbox", { name: "理由" }).fill(reason);
  await dialog.getByRole("button", { name: "申請する", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(
    row(page, latestReply).getByRole("button", { name: marked }),
  ).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await cleanup();
  await applyFixture(false);
});
// 画面の定期の取得と後始末の書き込みが重ならないよう、先に画面を閉じる（#486）。
// 後始末は page に依存させずに別に登録し、画面の準備や閉じる操作が失敗しても動くようにする
test.afterEach(async ({ page }) => {
  await closeTestPages(page);
});
test.afterEach(cleanup);

test("#482 7-2 AC-7・3-4 AC-4: 返信の申請・取消と通知、一般の閲覧範囲、本人の削除を確かめる", async ({
  page,
}) => {
  await login(page, "owner");
  await page.goto(thread);
  await expect(
    page.getByRole("button", { name: "参加する", exact: true }),
  ).toBeVisible();
  await submitRequest(page);
  const reply = row(page, latestReply);
  await reply.getByRole("button", { name: marked }).click();
  await expect(reply.getByText(reason)).toBeVisible();
  await reply.getByRole("button", { name: "申請を取り消す" }).click();
  await expect(reply.getByText("この申請を取り消しますか？")).toBeVisible();
  await reply.getByRole("button", { name: "取り消す", exact: true }).click();
  await expect(
    pane(page).getByText("緊急削除の申請を取り消しました"),
  ).toBeVisible();
  await expect(reply.getByRole("button", { name: marked })).toHaveCount(0);
  await submitRequest(page);
  await logout(page, "owner");

  await login(page, "admin");
  await page.goto("/notifications");
  const notifications = page.getByRole("list", { name: "通知の一覧" });
  const submitted = notifications
    .getByRole("listitem")
    .filter({
      hasText: "お知らせの投稿に緊急削除の申請が届きました",
    })
    .first();
  await expect(submitted).toBeVisible();
  await expect(submitted.getByText("未読", { exact: true })).toBeVisible();
  await submitted
    .getByRole("button", { name: /お知らせの投稿に緊急削除の申請が届きました/ })
    .click();
  await expect(page).toHaveURL(/\/emergency-deletion-requests$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(submitted.getByText("未読", { exact: true })).toHaveCount(0);
  const cancelled = notifications
    .getByRole("listitem")
    .filter({ hasText: "緊急削除の申請が取り消されました" });
  await expect(cancelled.getByText("未読", { exact: true })).toBeVisible();
  await cancelled
    .getByRole("button", { name: /緊急削除の申請が取り消されました/ })
    .click();
  await expect(page).toHaveURL(/\/emergency-deletion-requests$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(cancelled.getByText("未読", { exact: true })).toHaveCount(0);
  await logout(page, "admin");

  await login(page, "reader");
  await page.goto(thread);
  await expect(reply.getByText(latestReply)).toBeVisible();
  await expect(reply.getByRole("button", { name: marked })).toHaveCount(0);
  await expect(
    reply.getByRole("button", { name: /投稿の緊急削除を申請$/ }),
  ).toHaveCount(0);
  await logout(page, "reader");

  await login(page, "author");
  await page.goto(thread);
  await expect(reply.getByRole("button", { name: marked })).toBeVisible();
  await reply.getByRole("button", { name: "削除", exact: true }).click();
  await page
    .getByRole("dialog", { name: "メッセージの削除" })
    .getByRole("button", { name: "削除する" })
    .click();
  const reauth = page.getByRole("dialog", { name: "再認証" });
  await reauth.getByLabel("パスワード", { exact: true }).fill(password);
  await reauth.getByRole("button", { name: "再認証" }).click();
  await expect(
    pane(page).getByText("このメッセージは削除されました"),
  ).toBeVisible();
  await expect(pane(page).getByText(marked, { exact: true })).toHaveCount(0);
});

test("#482 AC-1: 依頼の通知から過去の返信を表示し、見出しから対象行へフォーカスを移す", async ({
  page,
}) => {
  await login(page, "owner");
  await page.goto(thread);
  await expect(row(page, oldReply)).toHaveCount(0);
  await pane(page).getByRole("button", { name: "以前の返信を表示" }).click();
  await row(page, oldReply)
    .getByRole("button", { name: /投稿の編集を依頼$/ })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "お知らせの投稿の編集の依頼",
  });
  await dialog.getByRole("button", { name: "依頼する" }).click();
  await expect(dialog).toBeHidden();
  await logout(page, "owner");

  await login(page, "author");
  await page.goto("/notifications");
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const replies = new RegExp(
    `/api/messages/${parentId}/replies\\?[^#]*cursor=`,
  );
  await page.route(replies, async (route) => {
    await hold;
    await route.continue();
  });
  try {
    await page
      .getByRole("list", { name: "通知の一覧" })
      .getByRole("button", { name: "お知らせの投稿に編集の依頼が届きました" })
      .click();
    await expect(page).toHaveURL(
      (url) => url.pathname + url.search === `${thread}&reply=${oldReplyId}`,
    );
    await expect(
      pane(page).getByRole("heading", { name: "スレッド" }),
    ).toBeFocused();
    await expect(
      pane(page).getByText("対象の返信を探しています"),
    ).toBeVisible();
  } finally {
    release();
  }
  const target = row(page, oldReply);
  await expect(target).toHaveAttribute("aria-current", "true");
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  await pane(page).getByRole("button", { name: "スレッドを閉じる" }).click();
  await expect(page).toHaveURL((url) => url.pathname + url.search === channel);
  const opener = page.getByRole("button", { name: /返信 (60|６０) 件/ });
  await opener.click();
  await pane(page).getByRole("button", { name: "スレッドを閉じる" }).click();
  await expect(opener).toBeFocused();
});
