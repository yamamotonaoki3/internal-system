import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";
import { closeTestPages } from "./support/close-test-pages";

const channel = "/channels/01JTE2E0000000000048100003";
const thread = `${channel}?thread=01JTE2E0000000000048100010`;
const parentText = "[E2E_TEST]#481 親の投稿";
const replyText = "[E2E_TEST]#481 対象の返信";
const reasonText = "[E2E_TEST]#481 掲載期間が終わったため";
const reasonLabel = "理由";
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
        `e2e/seeds/announcement-moderation-481${suffix}.sql`,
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
    .fill(`e2euser_481_${role}`);
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function logout(page: Page, role: Role) {
  await page
    .getByRole("button", { name: `アカウントメニュー（e2euser_481_${role}）` })
    .click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
}

test.beforeEach(async () => {
  await cleanup();
  await applyFixture(false);
});
// 画面の定期の取得と後始末の書き込みが重ならないよう、先に画面を閉じる（#486）。
// 後始末は page に依存させずに別に登録し、画面の準備や閉じる操作が失敗しても動くようにする
test.afterEach(async ({ page }) => {
  await closeTestPages(page);
});
test.afterEach(cleanup);

test("#481 AC-1・AC-2・AC-3: 依頼を投稿者に届け、再読み込みせず対応を反映する", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const room = page.getByRole("log", { name: "メッセージ一覧" });
  const pane = page.getByRole("region", { name: "スレッド" });
  const parent = room.getByRole("listitem").filter({ hasText: parentText });
  const reply = pane.getByRole("listitem").filter({ hasText: replyText });
  const deleteMark = "削除が依頼されています";
  const editMark = "編集が依頼されています";

  await login(page, "owner");
  await page.goto(channel);
  await expect(
    page.getByRole("button", { name: "参加する", exact: true }),
  ).toBeVisible();
  const requestDelete = parent.getByRole("button", {
    name: /投稿の削除を依頼$/,
  });
  await requestDelete.click();
  const deleteDialog = page.getByRole("dialog", {
    name: "お知らせの投稿の削除の依頼",
  });
  const reason = deleteDialog.getByRole("textbox", { name: reasonLabel });
  await expect(reason).toBeFocused();
  await reason.fill(reasonText);
  await deleteDialog.getByRole("button", { name: "キャンセル" }).click();
  await page
    .getByRole("dialog", { name: "入力した内容は失われます" })
    .getByRole("button", { name: "編集を続ける" })
    .click();
  await expect(reason).toBeFocused();
  await deleteDialog.getByRole("button", { name: "依頼する" }).click();
  await expect(deleteDialog).toBeHidden();
  await expect(parent.getByRole("button", { name: deleteMark })).toBeVisible();
  await logout(page, "owner");

  await login(page, "admin");
  await page.goto(thread);
  await expect(
    reply.getByRole("button", { name: /投稿の削除を依頼$/ }),
  ).toHaveCount(0);
  await reply.getByRole("button", { name: /投稿の編集を依頼$/ }).click();
  await page
    .getByRole("dialog", { name: "お知らせの投稿の編集の依頼" })
    .getByRole("button", { name: "依頼する" })
    .click();
  await expect(reply.getByRole("button", { name: editMark })).toBeVisible();
  await logout(page, "admin");

  await login(page, "reader");
  await page.goto(thread);
  await expect(reply.getByText(replyText)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /投稿の(編集|削除)を依頼$/ }),
  ).toHaveCount(0);
  await expect(page.getByText(/(編集|削除)が依頼されています/)).toHaveCount(0);
  await logout(page, "reader");

  await login(page, "author");
  await page.goto("/notifications");
  await page
    .getByRole("list", { name: "通知の一覧" })
    .getByRole("button", {
      name: "お知らせの投稿に削除の依頼が届きました",
    })
    .click();
  await expect(page).toHaveURL((url) => url.pathname + url.search === thread);
  const mark = pane.getByRole("button", { name: deleteMark });
  await mark.focus();
  await mark.press("Enter");
  await expect(pane.getByText(reasonText)).toBeVisible();
  await expect(pane.getByText("e2euser_481_owner")).toBeVisible();
  await mark.press("Space");
  await expect(pane.getByText(reasonText)).toHaveCount(0);
  await expect(parent.getByRole("button", { name: deleteMark })).toBeVisible();

  await parent.getByRole("button", { name: "編集", exact: true }).click();
  await parent
    .getByRole("textbox", { name: "メッセージの編集" })
    .fill(`${parentText}（更新）`);
  await parent.getByRole("button", { name: "保存", exact: true }).click();
  await expect(parent.getByText(`${parentText}（更新）`)).toBeVisible();
  await expect(page.getByText(deleteMark, { exact: true })).toHaveCount(0);
  await expect(reply.getByRole("button", { name: editMark })).toBeVisible();
});
