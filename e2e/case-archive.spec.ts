// #151（151-b）5-1 AC-22（アーカイブ）、3-3 AC-1、画面 S-17：案件のアーカイブの主な流れを、画面からバックエンドまで通して確かめる（実ブラウザ）。
// 流れ：担当部署のオーナーが S-17 の「⋯」→「アーカイブ」→ 理由 → 再認証 → 案件の一覧（S-16）へ移り、一覧から消える
//   → 別のブラウザの参加者の通知に「参加している案件がアーカイブされました」→ 押すと「この案件はアーカイブされました」と出て、案件は開かない。
// 判定の順・認可・同時の操作・各経路の 404 は backend のテスト、画面の分岐は frontend の CaseArchive.test.tsx で確かめ、ここでは重ねない。
// 実ブラウザでしか確かめられないもの（ダイアログ・再認証の最初のフォーカス）と、再読み込みせずに一覧・サイドバーから消えること、通知の理由の表示を確かめる。
// 消えたことは、同じ一覧・サイドバーの対照の案件の行が出た後に確かめる（読み込みの前の 0 件で通らないため。レビュー5回目 軽微1）。
// 前提：e2e/seeds/case-archive.sql（[E2E_TEST]部署151B・e2euser_case151_owner／_member・取引先 テスト商事保管 [E2E_TEST]（QAR）・進行中の案件 QAR-261215-0001）。
//   案件の状態を変えるため、毎回 seed で作り直す。後始末は e2e/seeds/case-archive-cleanup.sql（識別子だけ。残数 0 を確かめる）。
// ログインの試行制限に当たらないよう、ログインは利用者ごとに1回だけにする（それぞれ別のブラウザのコンテキスト）。
import { execFile } from "node:child_process";
import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const CASE_ID = "01JTE2E00000000000W0011151";
const CASE_TITLE = "[E2E_TEST] アーカイブの確認";
// アーカイブしない対照の案件（同じ一覧に残る）
const CONTROL_CASE_ID = "01JTE2E00000000000W0014151";
const REASON = "[E2E_TEST]整理のため";
const ARCHIVED_NOTICE = "参加している案件がアーカイブされました";
const caseLink = (scope: Page | Locator, caseId: string) =>
  scope.locator(`a[href="/cases/${caseId}"]`);
const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "メインメニュー" });

function run(args: readonly string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      [...args],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

const seedFile = (file: "case-archive.sql" | "case-archive-cleanup.sql") =>
  run(["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`]);

type Signed = { context: BrowserContext; page: Page };

async function signIn(
  browser: Browser,
  baseURL: string | undefined,
  loginId: string,
): Promise<Signed> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  return { context, page };
}

const main = (page: Page) => page.getByRole("main");

let owner: Signed | undefined;
let member: Signed | undefined;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser, baseURL }) => {
  await seedFile("case-archive-cleanup.sql");
  await seedFile("case-archive.sql");
  owner = await signIn(browser, baseURL, "e2euser_case151_owner");
  member = await signIn(browser, baseURL, "e2euser_case151_member");
});

test.afterAll(async () => {
  for (const opened of [owner, member]) await opened?.context.close();
  const output = await seedFile("case-archive-cleanup.sql");
  expect(output).toContain("remaining_users");
  expect(output).not.toMatch(/"remaining_\w+":\s*[1-9]/);
});

test("#151 5-1 AC-22・3-3 AC-1: オーナーが案件をアーカイブすると、一覧から消え、参加者に通知が届き、通知からは案件を開けない", async () => {
  const po = (owner as Signed).page;
  const pm = (member as Signed).page;

  // アーカイブの前は、参加者のサイドバーに案件が出る（消えたことの対照）
  const sidebarLink = pm.locator(`a[href="/cases/${CASE_ID}"]`);
  await pm.goto("/");
  await expect(sidebarLink.first()).toBeVisible();

  // ---- オーナー：「⋯」→「アーカイブ」→ 理由 → 再認証 → 一覧へ ----
  await po.goto(`/cases/${CASE_ID}`);
  await expect(main(po).getByRole("heading", { level: 1 })).toHaveText(
    CASE_TITLE,
  );
  await main(po)
    .getByRole("button", { name: "案件の操作", exact: true })
    .click();
  await po.getByRole("menuitem", { name: "アーカイブ", exact: true }).click();
  const archive = po.getByRole("dialog", {
    name: `案件「${CASE_TITLE}」をアーカイブしますか`,
  });
  await expect(archive).toBeVisible();
  // 開いたダイアログの最初のフォーカスは、理由の欄（実ブラウザの showModal の動き）
  await expect(archive.getByLabel(/理由/)).toBeFocused();
  await archive.getByLabel(/理由/).fill(REASON);
  await archive
    .getByRole("button", { name: "アーカイブ", exact: true })
    .click();
  const reauth = po.getByRole("dialog", { name: "再認証" });
  await expect(reauth).toBeVisible();
  await expect(reauth.getByLabel("パスワード", { exact: true })).toBeFocused();
  await reauth.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  const archived = po.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === `/api/cases/${CASE_ID}/delete`,
  );
  await reauth.getByRole("button", { name: "再認証" }).click();
  expect((await archived).status()).toBe(200);
  await expect(po).toHaveURL(/\/cases$/);

  // 本人：再読み込みせずに、一覧とサイドバーの対照の行が出てから、対象の件名・リンクが無いことを確かめる
  await expect(caseLink(main(po), CONTROL_CASE_ID).first()).toBeVisible();
  await expect(caseLink(sidebar(po), CONTROL_CASE_ID).first()).toBeVisible();
  await expect(main(po).getByText(CASE_TITLE)).toHaveCount(0);
  await expect(main(po).getByText("QAR-261215-0001")).toHaveCount(0);
  await expect(caseLink(po, CASE_ID)).toHaveCount(0);

  // ---- 参加者：サイドバーから消え、直接開いても中身が出ない。通知 → 押すと案件は開かず、アーカイブの旨が出る ----
  await pm.goto("/");
  // 同じ一覧の対照の行が出てから（一覧が読み込まれてから）、対象が無いことを確かめる
  await expect(
    pm.locator(`a[href="/cases/${CONTROL_CASE_ID}"]`).first(),
  ).toBeVisible();
  await expect(sidebarLink).toHaveCount(0);
  await pm.goto(`/cases/${CASE_ID}`);
  await expect(main(pm).getByRole("heading", { name: CASE_TITLE })).toHaveCount(
    0,
  );
  await expect(main(pm).getByText("案件が見つかりません")).toBeVisible();
  await pm.goto("/");
  await pm.getByRole("banner").getByRole("link", { name: /^通知/ }).click();
  await expect(pm).toHaveURL(/\/notifications$/);
  const notice = main(pm).getByRole("button", {
    name: new RegExp(ARCHIVED_NOTICE),
  });
  await expect(notice.first()).toBeVisible();
  // 理由は通知の行にテキストとして出る
  await expect(notice.first()).toContainText(`（理由：${REASON}）`);
  await notice.first().click();
  await expect(pm).not.toHaveURL(new RegExp(`/cases/${CASE_ID}$`));
  await expect(pm.getByText("この案件はアーカイブされました")).toBeVisible();
});
