import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const ASSIGNED = "e2euser_acsrch_assigned";
const SECOND = "e2euser_acsrch_second";
const INDEPENDENT = "e2euser_acsrch_independent";
const INACTIVE = "e2euser_acsrch_inactive";
const LONG = "e2euser_acsrch_long";

function seedFile(file: "accounts-search.sql" | "accounts-search-cleanup.sql") {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function cleanup() {
  const output = await seedFile("accounts-search-cleanup.sql");
  for (const table of [
    "users",
    "departments",
    "assignments",
    "audits",
    "sessions",
  ]) {
    expect(output).toMatch(new RegExp(`"remaining_${table}":\\s*0\\b`));
  }
}

test.beforeAll(async () => {
  await cleanup();
  await seedFile("accounts-search.sql");
});
test.afterAll(cleanup);

async function openAccounts(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 });
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill("e2euser_acsrch_admin");
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/accounts");
  await expect(
    page.getByRole("heading", { name: "アカウント管理" }),
  ).toBeVisible();
}

const row = (page: Page, id: string) =>
  page.getByRole("row", { name: new RegExp(id) });

test("#463 AC-1・AC-2・AC-4: 幅1280でIDと表示名を検索し、部署と状態を再読み込みせずに絞り込む", async ({
  page,
}) => {
  await openAccounts(page, 1280);
  await expect(row(page, ASSIGNED)).toBeVisible();
  await expect(
    row(page, ASSIGNED).getByRole("button", {
      name: `${ASSIGNED}の情報を変更`,
    }),
  ).toBeVisible();
  await expect(
    row(page, ASSIGNED).getByRole("button", { name: `${ASSIGNED}の操作` }),
  ).toBeHidden();
  let mainNavigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) mainNavigations += 1;
  });
  const input = page.getByRole("textbox", { name: "ユーザーIDか表示名で検索" });
  const search = page.getByRole("button", { name: "検索", exact: true });
  await input.fill("SRCH_ASSIG");
  await input.press("Enter");
  await expect(row(page, SECOND)).toHaveCount(0);
  await expect(row(page, ASSIGNED)).toBeVisible();
  await input.fill("検索対象");
  await search.click();
  await expect(row(page, SECOND)).toBeVisible();
  await expect(row(page, LONG)).toHaveCount(0);
  const departments = page.getByRole("combobox", { name: "所属部署" });
  await departments.selectOption({ label: "[E2E_TEST]463検索第二部署" });
  await search.click();
  await expect(row(page, ASSIGNED)).toHaveCount(0);
  await expect(row(page, SECOND)).toBeVisible();
  await departments.selectOption({ label: "所属なし" });
  await search.click();
  await expect(row(page, INDEPENDENT)).toBeVisible();
  await expect(row(page, INACTIVE)).toBeVisible();
  await expect(row(page, SECOND)).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "状態" })
    .selectOption({ label: "無効" });
  await search.click();
  await expect(row(page, INDEPENDENT)).toHaveCount(0);
  await expect(row(page, INACTIVE)).toBeVisible();
  expect(mainNavigations).toBe(0);
});

test("#463 AC-3・AC-4: 幅375でカードと操作メニューを使え、閉じるとメニューにフォーカスが戻る", async ({
  page,
}) => {
  await openAccounts(page, 375);
  const active = row(page, LONG);
  await expect(
    active.getByText("メールアドレス", { exact: true }),
  ).toBeVisible();
  await expect(active).toHaveCSS("display", "block");
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await expect(
    active.getByRole("button", {
      name: /情報を変更|異動|再発行|無効化/,
      includeHidden: true,
    }),
  ).toHaveCount(4);
  for (const label of [
    `${LONG}の情報を変更`,
    `${LONG}を異動`,
    `${LONG}のパスワードを再発行`,
    `${LONG}を無効化`,
  ]) {
    await expect(
      active.getByRole("button", { name: label, includeHidden: true }),
    ).toBeHidden();
  }
  const menu = active.getByRole("button", { name: `${LONG}の操作` });
  await menu.click();
  await active.getByRole("menuitem", { name: `${LONG}の情報を変更` }).click();
  const edit = page.getByRole("dialog", { name: "社員情報の変更" });
  await edit.getByRole("button", { name: "キャンセル" }).click();
  await expect(edit).toHaveCount(0);
  await expect(menu).toBeFocused();

  await menu.click();
  await active
    .getByRole("menuitem", { name: `${LONG}のパスワードを再発行` })
    .click();
  const reissue = page.getByRole("dialog", { name: "パスワードの再発行" });
  await reissue.getByRole("button", { name: "キャンセル" }).click();
  await expect(reissue).toHaveCount(0);
  await expect(menu).toBeFocused();

  const inactive = row(page, INACTIVE);
  await expect(
    inactive.getByRole("button", { name: `${INACTIVE}を再有効化` }),
  ).toBeVisible();
  const inactiveMenu = inactive.getByRole("button", {
    name: `${INACTIVE}の操作`,
  });
  await inactiveMenu.click();
  await expect(inactive.getByRole("menuitem", { name: /再発行/ })).toHaveCount(
    0,
  );
  await expect(
    inactive.getByRole("button", { name: /再発行/, includeHidden: true }),
  ).toHaveCount(0);
  await inactive
    .getByRole("menuitem", { name: `${INACTIVE}を再有効化` })
    .click();
  const reactivate = page.getByRole("dialog", { name: "アカウントの再有効化" });
  await reactivate.getByRole("button", { name: "キャンセル" }).click();
  await expect(reactivate).toHaveCount(0);
  await expect(inactiveMenu).toBeFocused();
});
