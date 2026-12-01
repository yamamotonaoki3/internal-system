// #243：S-05 の投稿者名からカードを開く主な流れと、実ブラウザの popover・フォーカスを確かめる。
// B は参加者なので今の名前が参加者一覧にも出る。「開く前は今の名前がない」は role=log の中だけで確かめる。
import { execFile } from "node:child_process";
import type { Locator } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const CHANNEL_ID = "01JTE2E2430000000000000C01";
const AUTHOR_B_ID = "01JTE2E2430000000000000A02";
const POSTED_NAME_B = "E2E投稿時の名前B";
const CURRENT_NAME_B = "E2E今の名前B";
const NAME_A = "E2Eカード閲覧者A";
const BODY_B = "[E2E_TEST]プロフィールカード243の投稿B";
const BODY_A = "[E2E_TEST]プロフィールカード243の自分の投稿A";

function seedFile(
  file: "messages-profile-card.sql" | "messages-profile-card-cleanup.sql",
) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function cardFor(trigger: Locator) {
  const panelId = await trigger.getAttribute("popovertarget");
  if (panelId === null) throw new Error("カードの popover がありません");
  return trigger.page().locator(`[id="${panelId}"]`);
}

test.beforeAll(async () => {
  await seedFile("messages-profile-card-cleanup.sql");
  await seedFile("messages-profile-card.sql");
});
test.afterAll(async () => {
  const output = await seedFile("messages-profile-card-cleanup.sql");
  // 空の出力や残数の欠落を成功としない。DM の部屋の残数も、関連を消す前に SQL が返す。
  for (const name of [
    "remaining_direct_rooms",
    "remaining_users",
    "remaining_departments",
    "remaining_channels",
    "remaining_rooms",
    "remaining_messages",
    "remaining_conversations",
    "remaining_conversation_members",
    "remaining_channel_members",
    "remaining_sessions",
    "remaining_read_positions",
    "remaining_search_documents",
    "remaining_notifications",
    "remaining_audit_logs",
  ]) {
    expect(output).toMatch(new RegExp(`"${name}":\\s*0\\b`));
  }
  expect(output).not.toMatch(/"remaining_\w+":\s*[1-9]/);
});

test("#243 AC-1・AC-2・AC-4・AC-5: チャンネルで有効な投稿者の名前からカードを開き、DM へ進む。自分の名前のカードには「DMを送る」がない", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill("e2euser_pc243_a");
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto(`/channels/${CHANNEL_ID}`);

  const log = page.getByRole("log");
  const rowB = log.getByRole("listitem").filter({ hasText: BODY_B });
  await expect(rowB).toContainText(POSTED_NAME_B);
  await expect(log).not.toContainText(CURRENT_NAME_B);
  const triggerB = rowB.getByRole("button", {
    name: POSTED_NAME_B,
    exact: true,
  });
  const cardB = await cardFor(triggerB);
  const profileRequest = page.waitForRequest(
    (request) =>
      request.method() === "GET" &&
      /\/api\/users\/[^/]+\/profile-card$/.test(
        new URL(request.url()).pathname,
      ),
  );
  await triggerB.click();
  expect(new URL((await profileRequest).url()).pathname).toBe(
    `/api/users/${AUTHOR_B_ID}/profile-card`,
  );
  await expect(cardB).toBeVisible();
  await expect(cardB).toContainText("テスト本名243B");
  await expect(cardB).toContainText("[E2E_TEST]部署243");
  await expect(cardB).toContainText(CURRENT_NAME_B);
  await expect(triggerB).toHaveAccessibleName(POSTED_NAME_B);
  await expect(rowB.locator("p [popover]")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(cardB).toBeHidden();
  await expect(triggerB).toBeFocused();
  await expect(rowB).not.toContainText(CURRENT_NAME_B);
  await page.keyboard.press("Enter");
  await expect(cardB).toBeVisible();
  await expect(cardB).toContainText(CURRENT_NAME_B);
  await page.keyboard.press("Escape");
  await expect(cardB).toBeHidden();
  await expect(triggerB).toBeFocused();
  await expect(triggerB).toHaveAccessibleName(POSTED_NAME_B);
  await expect(rowB).toContainText(POSTED_NAME_B);
  await expect(rowB).not.toContainText(CURRENT_NAME_B);

  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill(BODY_A);
  const posted = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/rooms/${CHANNEL_ID}/messages`,
  );
  await page.getByRole("button", { name: "送信", exact: true }).click();
  expect((await posted).status()).toBe(201);
  const rowA = log.getByRole("listitem").filter({ hasText: BODY_A });
  await expect(rowA).toBeVisible();
  await expect(composer).toHaveValue("");
  const triggerA = rowA.getByRole("button", { name: NAME_A, exact: true });
  await triggerA.click();
  const cardA = await cardFor(triggerA);
  await expect(cardA).toBeVisible();
  await expect(cardA).toContainText("テスト本名243A");
  await expect(cardA.getByRole("button", { name: /DM ?を送る/ })).toHaveCount(
    0,
  );
  await expect(cardA).not.toContainText(/DM ?を送る/);
  await page.keyboard.press("Escape");
  await expect(cardA).toBeHidden();

  await triggerB.click();
  await expect(cardB).toBeVisible();
  await expect(cardB).toContainText(CURRENT_NAME_B);
  const startRequest = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/dms",
  );
  await cardB
    .getByRole("button", {
      name: "E2E投稿時の名前B さんに DMを送る",
      exact: true,
    })
    .click();
  expect((await startRequest).postDataJSON()).toEqual({
    partnerUserId: AUTHOR_B_ID,
  });
  await expect(page).toHaveURL(/\/dms\/[^/]+$/);
  await expect(
    page.getByRole("main").getByRole("heading", { level: 1 }),
  ).toHaveText(`@${CURRENT_NAME_B}`);
});
