import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

type Seed = "profile" | "accounts-info" | "threads";
const ROOM = "01JTE2E1370000000000000C01";
const PARENT = "[E2E_TEST]親2の古いスレッド";

function seedFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}.sql`],
      { windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function cleanup(seed: Seed) {
  const output = await seedFile(`${seed}-cleanup`);
  expect(output).toMatch(/"remaining_users":\s*0\b/);
  expect(output).not.toMatch(/"remaining_\w+":\s*[1-9]/);
}

function testWithSeed(
  seed: Seed,
  title: string,
  run: (fixtures: { page: Page }) => Promise<void>,
) {
  // 全体管理者のシードは同時に登録できないため、シナリオごとに投入・削除する。
  test.describe(() => {
    test.beforeAll(async () => {
      await cleanup(seed);
      await seedFile(seed);
    });
    test.afterAll(() => cleanup(seed));
    test(title, run);
  });
}

async function login(page: Page, loginId: string) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

const confirmation = (page: Page) =>
  page.getByRole("dialog", { name: "入力した内容は失われます" });
const keep = (page: Page) =>
  confirmation(page).getByRole("button", { name: "編集を続ける" });
const discard = (page: Page) =>
  confirmation(page).getByRole("button", { name: "破棄して離れる" });

testWithSeed(
  "profile",
  "#245 AC-1・AC-2・AC-4 E-1: 表示名の保存前は画面移動と再読み込みを確認し、保存後は移動できる",
  async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await login(page, "e2euser_profile_member");
    await page.goto("/profile");
    const name = page.getByRole("textbox", { name: "表示名" });
    const members = page
      .getByRole("navigation", { name: "メインメニュー" })
      .getByRole("link", { name: "社員一覧", exact: true });
    const changed = "[E2E_TEST]未保存の表示名";
    await name.click();
    await name.fill(changed);
    await members.click();
    await expect(keep(page)).toBeFocused();
    await keep(page).click();
    await expect(page).toHaveURL(/\/profile$/);
    await expect(name).toHaveValue(changed);

    const unload = page.waitForEvent("dialog");
    await page.evaluate(() => {
      window.setTimeout(() => window.location.reload(), 0);
    });
    const dialog = await unload;
    await dialog.dismiss();
    expect(dialog.type()).toBe("beforeunload");
    await expect(name).toHaveValue(changed);

    await page.getByRole("button", { name: "表示名を保存" }).click();
    await expect(
      page.getByRole("button", { name: `アカウントメニュー（${changed}）` }),
    ).toBeVisible();
    await members.click();
    await expect(page).toHaveURL(/\/members$/);
    await expect(confirmation(page)).toHaveCount(0);
  },
);

testWithSeed(
  "accounts-info",
  "#245 AC-1・AC-4 E-2: 社員情報を編集中に Esc を押すと、モーダルの上で確認する",
  async ({ page }) => {
    await login(page, "e2euser_info_admin");
    await page.goto("/accounts");
    await page
      .getByRole("row", { name: /e2euser_info_target/ })
      .getByRole("button", {
        name: "e2euser_info_targetの情報を変更",
        exact: true,
      })
      .click();
    const info = page.getByRole("dialog", { name: "社員情報の変更" });
    const extension = info.getByLabel(/内線番号/);
    await extension.fill("245-0001");
    await page.keyboard.press("Escape");
    await expect(keep(page)).toBeFocused();
    await keep(page).click();
    await expect(info).toBeVisible();
    await expect(info.getByRole("textbox", { name: /役職/ })).toBeFocused();
    await expect(extension).toHaveValue("245-0001");
    await page.keyboard.press("Escape");
    await discard(page).click();
    await expect(info).toHaveCount(0);
  },
);

testWithSeed(
  "threads",
  "#245 AC-4・AC-5 E-3: スレッドを閉じる確認はフォーカスを戻し、部屋の下書きを残す",
  async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await login(page, "e2euser_thr_a");
    await page.goto(`/channels/${ROOM}`);
    const roomInput = page.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await roomInput.fill("[E2E_TEST]部屋の書きかけ");
    const openThread = (text: string) =>
      page
        .getByRole("log", { name: "メッセージ一覧" })
        .getByRole("listitem")
        .filter({ hasText: text })
        .getByRole("button", { name: /^返信/ });
    const opener = openThread(PARENT);
    const pane = page.getByRole("region", { name: "スレッド", exact: true });
    const reply = pane.getByRole("textbox", { name: "返信", exact: true });
    const close = pane.getByRole("button", {
      name: "スレッドを閉じる",
      exact: true,
    });
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 800 });
      await opener.click();
      await reply.fill("[E2E_TEST]返信の書きかけ");
      await close.click();
      await keep(page).click();
      await expect(close).toBeFocused();
      await expect(reply).toHaveValue("[E2E_TEST]返信の書きかけ");
      await close.click();
      await discard(page).click();
      await expect(pane).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(roomInput).toHaveValue("[E2E_TEST]部屋の書きかけ");
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    const otherOpener = openThread("[E2E_TEST]親3の新しいスレッド");
    await opener.click();
    await reply.fill("[E2E_TEST]切り替え前の返信");
    await otherOpener.click();
    await discard(page).click();
    await expect(pane.getByRole("heading", { name: "スレッド" })).toBeFocused();
    await expect(
      pane.getByText("[E2E_TEST]親3の新しいスレッド", { exact: true }),
    ).toBeVisible();
    await close.click();
    await expect(pane).toHaveCount(0);
    await expect(otherOpener).toBeFocused();
  },
);
