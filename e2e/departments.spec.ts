// #196 AC-1・AC-2・AC-3・AC-4: 架空の全体管理者で、部署の作成（再認証）→ 一覧 → 改名 → オーナー交代（元部署の後任あり）を画面から確かめる。
// 一般社員には部署管理のメニューが出ず、直接URLでも画面を出さないことも確かめる。
// 前提：e2e/seeds/departments.sql（e2euser_dept_admin・既存部署「[E2E_TEST]部署196営業」とそのオーナー・一般社員）。
// 後始末は e2e/seeds/departments-cleanup.sql（社員ID e2euser_dept_・部署名 [E2E_TEST]部署196 の識別子だけ）。
import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const createdName = "[E2E_TEST]部署196新規";
const renamedName = "[E2E_TEST]部署196改名";
const longDepartment = `[E2E_TEST]部署196${"W".repeat(35)}`;
const longOwner = "W".repeat(30);

function seedFile(
  file: "departments.sql" | "departments-cleanup.sql",
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

async function cleanup() {
  const output = await seedFile("departments-cleanup.sql");
  for (const table of ["users", "departments", "channels"]) {
    expect(output).toMatch(new RegExp(`"remaining_${table}":\\s*0\\b`));
  }
}

async function login(page: Page, loginId: string) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン" }).click();
  await expect(page).toHaveURL(/\/$/);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await cleanup();
  await seedFile("departments.sql");
});
test.afterAll(async () => {
  await cleanup();
});

test("#462 AC-1・AC-2・AC-5・AC-6・AC-7: 部署の作成、改名、オーナー交代、専用チャンネルへの移動", async ({
  page,
}) => {
  await login(page, "e2euser_dept_admin");
  // 管理メニューの「部署」のまとまりは既定で閉じている。閉じたドロワーにも同じ項目があるため、メインメニューに絞る
  const nav = page.getByRole("navigation", { name: "メインメニュー" });
  await nav.locator("summary", { hasText: /^部署$/ }).click();
  await nav.getByRole("link", { name: "部署管理", exact: true }).click();
  await expect(page).toHaveURL(/\/departments$/);
  await expect(page.getByRole("heading", { name: "部署管理" })).toBeVisible();
  await expect(
    page.getByRole("row", { name: /\[E2E_TEST\]部署196営業/ }),
  ).toContainText("E2E部署オーナー");

  // 作成（S-08）。再認証のダイアログを挟む
  await page.getByRole("link", { name: "部署を作成" }).click();
  await expect(page).toHaveURL(/\/departments\/new$/);
  await page.getByRole("textbox", { name: "部署名" }).fill(createdName);
  await page.getByRole("button", { name: "作成", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "再認証" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "再認証" }).click();
  await expect(page).toHaveURL(/\/departments$/);
  const created = page.getByRole("row", {
    name: new RegExp(createdName.replace(/[[\]]/g, "\\$&")),
  });
  await expect(created).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "部署を作成しました" }),
  ).toBeVisible();
  // 指名しなければ、作った全体管理者がオーナー
  await expect(created).toContainText("E2E部署管理者");
  // 部署の削除・無効化の操作は出さない（2-1 AC-14）
  await expect(page.getByRole("button", { name: /削除|無効/ })).toHaveCount(0);

  // 改名（再認証の有効期間内なので、ダイアログは出ない）
  const joined = nav
    .locator("div")
    .filter({ has: page.getByText("参加中のチャンネル", { exact: true }) })
    .filter({ has: page.getByRole("link", { name: createdName, exact: true }) })
    .last();
  const oldChannel = joined.getByRole("link", {
    name: createdName,
    exact: true,
  });
  await expect(oldChannel).toBeVisible();
  const href = await oldChannel.getAttribute("href");
  expect(href).toMatch(/^\/channels\//);
  await created
    .getByRole("button", { name: `${createdName}の名前を変更` })
    .click();
  await page.getByRole("textbox", { name: "部署名" }).fill(renamedName);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const renamed = page.getByRole("row", {
    name: new RegExp(renamedName.replace(/[[\]]/g, "\\$&")),
  });
  await expect(renamed).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "部署名を変更しました" }),
  ).toBeVisible();
  const joinedAfter = nav
    .locator("div")
    .filter({ has: page.getByText("参加中のチャンネル", { exact: true }) })
    .filter({ has: page.getByRole("link", { name: renamedName, exact: true }) })
    .last();
  await expect(
    joinedAfter.getByRole("link", { name: renamedName, exact: true }),
  ).toHaveAttribute("href", href ?? "");
  await expect(
    joinedAfter.getByRole("link", { name: createdName, exact: true }),
  ).toHaveCount(0);

  // オーナー交代：別部署の現オーナーを任命し、元部署の後任を選ぶ（0-8 AC-10）
  await renamed
    .getByRole("button", { name: `${renamedName}のオーナーを変更` })
    .click();
  const ownerDialog = page.getByRole("dialog", { name: "オーナーの変更" });
  await expect(ownerDialog).toBeVisible();
  await ownerDialog
    .getByRole("searchbox", { name: "新しいオーナーを探す（社員ID・表示名）" })
    .fill("dept_owner");
  await expect(
    ownerDialog
      .getByRole("combobox", { name: "新しいオーナー" })
      .locator("option"),
  ).toHaveCount(2);
  await ownerDialog
    .getByRole("combobox", { name: "新しいオーナー" })
    .selectOption({ label: "E2E部署オーナー（e2euser_dept_owner）" });
  await ownerDialog
    .getByRole("combobox", { name: "元部署の後任" })
    .selectOption({ label: "E2E部署メンバー（e2euser_dept_member）" });
  await ownerDialog.getByRole("button", { name: "内容を確認" }).click();
  await expect(
    ownerDialog.getByRole("heading", { name: "内容の確認" }),
  ).toBeFocused();
  await expect(
    ownerDialog.getByText("この操作は監査ログに残ります"),
  ).toBeVisible();
  await ownerDialog.getByRole("button", { name: "変更する" }).click();
  await expect(ownerDialog).toBeHidden();
  await expect(
    page.getByRole("status").filter({ hasText: "任命しました" }),
  ).toBeVisible();
  await expect(renamed).toContainText("E2E部署オーナー");
  await expect(
    page.getByRole("row", { name: /\[E2E_TEST\]部署196営業/ }),
  ).toContainText("E2E部署メンバー");
  const dedicated = renamed.getByRole("link", {
    name: `${renamedName}の専用チャンネルを開く`,
  });
  await expect(dedicated).toHaveAttribute("href", href ?? "");
  await dedicated.click();
  await expect(
    page.getByRole("heading", { name: renamedName, exact: true }),
  ).toBeVisible();
});

test("#462 AC-3・AC-4・AC-6: スマートフォンで長い名前の部署カードと確認画面が収まる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await login(page, "e2euser_dept_admin");
  await page.goto("/departments");
  const card = page.getByRole("row").filter({ hasText: longDepartment });
  await expect(card).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  expect(
    await card.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  const cardBounds = await card.boundingBox();
  const name = await card
    .getByText(longDepartment, { exact: true })
    .boundingBox();
  const owner = await card.getByText(longOwner, { exact: true }).boundingBox();
  if (!cardBounds || !name || !owner)
    throw new Error("部署カードと名前の位置が取得できませんでした");
  for (const box of [name, owner])
    expect(box.x + box.width).toBeLessThanOrEqual(
      cardBounds.x + cardBounds.width,
    );
  expect(name.y).toBeLessThan(owner.y);
  await expect(
    card.getByRole("cell", { name: "なし", exact: true }),
  ).toBeVisible();
  await card
    .getByRole("button", { name: `${longDepartment}のオーナーを変更` })
    .click();
  const dialog = page.getByRole("dialog", { name: "オーナーの変更" });
  await dialog
    .getByRole("combobox", { name: "新しいオーナー" })
    .selectOption({ label: "E2E部署一般（e2euser_dept_general）" });
  await dialog.getByRole("button", { name: "内容を確認" }).click();
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  const change = await dialog
    .getByRole("button", { name: "変更する" })
    .boundingBox();
  const back = await dialog.getByRole("button", { name: "戻る" }).boundingBox();
  const cancel = await dialog
    .getByRole("button", { name: "キャンセル" })
    .boundingBox();
  if (!change || !back || !cancel)
    throw new Error("交代の確認に使うボタンの位置が取得できませんでした");
  expect(change.x).toBeCloseTo(back.x);
  expect(back.x).toBeCloseTo(cancel.x);
  expect(change.y + change.height).toBeLessThan(back.y);
  expect(back.y + back.height).toBeLessThan(cancel.y);
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toBeHidden();
});

test("#196 AC-4（2-1 AC-4・7-1 AC-3）: 一般社員には部署管理のメニューが出ず、直接URLでも画面を出さない", async ({
  page,
}) => {
  // 1件目のテストがオーナー交代で e2euser_dept_member をオーナーにするため、誰もオーナーにしない一般社員で確かめる
  await login(page, "e2euser_dept_general");
  // 閉じた <details> の中のリンクは getByRole では数えられないため、DOM 上の有無で確かめる
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("ホーム");
  await expect(page.locator('a[href="/departments"]')).toHaveCount(0);
  await expect(
    page
      .getByRole("navigation", { name: "メインメニュー" })
      .locator("summary", { hasText: /^部署$/ }),
  ).toHaveCount(0);
  // #499：一般社員には、管理メニューの外にアーカイブ（S-38）の入口が出る。
  await expect(page.locator('a[href="/channel-management"]')).toHaveCount(0);
  await expect(
    page
      .getByRole("navigation", { name: "メインメニュー" })
      .getByRole("link", { name: "アーカイブ", exact: true }),
  ).toHaveAttribute("href", "/archive");
  await page.goto("/departments");
  await expect(
    page.getByRole("heading", { name: "ページが見つかりません" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "部署管理" })).toHaveCount(0);
  await page.goto("/departments/new");
  await expect(
    page.getByRole("heading", { name: "ページが見つかりません" }),
  ).toBeVisible();
});
