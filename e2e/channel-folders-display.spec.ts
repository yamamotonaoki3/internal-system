// #419：社員の並びと共通レイアウトを実ブラウザで確認する。ログインは2人で各1回。
import { execFile } from "node:child_process";
import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { roomLinkName } from "./room-link";

const D1 = "01JTE2E4190000000000000D01";
const D2 = "01JTE2E4190000000000000D02";
const C1 = "01JTE2E4190000000000000C01";
const C2 = "01JTE2E4190000000000000C02";
const C5 = "01JTE2E4190000000000000C05";
const SECRET_ID = "01JTE2E4190000000000000C03";
const JOINED = "E2E_TEST_cfd_joined";
const PUBLIC = "E2E_TEST_cfd_public";
const SECRET = "E2E_TEST_cfd_secret";
const ANNOUNCEMENT = "[E2E_TEST]部署419D1のお知らせ";
const DEDICATED = "[E2E_TEST]部署419D1";
const MARKER = "channel-folders-display-419";

function seedFile(
  file: "channel-folders-display.sql" | "channel-folders-display-cleanup.sql",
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
function expectCleanup(output: string) {
  for (const field of [
    "folder_items",
    "folders",
    "search_documents",
    "thread_read_positions",
    "reactions",
    "mentions",
    "read_positions",
    "notifications",
    "messages",
    "memberships",
    "channels",
    "rooms",
    "audits",
    "sessions",
    "assignments",
    "users",
    "departments",
  ]) {
    const values = [
      ...output.matchAll(new RegExp(`"remaining_${field}":\\s*(-?\\d+)`, "g")),
    ].map((match) => Number(match[1]));
    expect(values, `${field} の結果があり、残数が0`).toEqual([0]);
  }
}
type Guarded = { context: BrowserContext; page: Page; errors: string[] };
let member: Guarded | undefined;
let owner: Guarded | undefined;
function opened(value: Guarded | undefined): Guarded {
  if (value === undefined) throw new Error("#419のブラウザがありません");
  return value;
}
async function login(browser: Browser, loginId: string): Promise<Guarded> {
  const context = await browser.newContext({
    baseURL: "http://localhost:5173",
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  let loginCompleted = false;
  // 未ログイン時のセッション確認の401だけを、ログイン完了まで許す。
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !(
        !loginCompleted &&
        message.location().url.endsWith("/api/auth/session") &&
        /Failed to load resource: the server responded with a status of 401/.test(
          message.text(),
        )
      )
    )
      errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  // 共通login.sqlの架空のfixture。本物の認証情報ではない。
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  loginCompleted = true;
  return { context, page, errors };
}
const nav = (page: Page) =>
  page.getByRole("navigation", { name: "メインメニュー", exact: true });
const ownSection = (root: Page | Locator) =>
  root
    .getByText("自部署のチャンネル（[E2E_TEST]部署419D1）", { exact: true })
    .locator("..");
const row = (page: Page, name: string) =>
  page.getByRole("main").getByRole("link", { name, exact: true }).locator("..");
async function markDocument(page: Page) {
  await page.evaluate(
    (marker) => Reflect.set(window, "__folderDisplayDocument", marker),
    MARKER,
  );
}
async function sameDocument(page: Page) {
  expect(
    await page.evaluate(() => Reflect.get(window, "__folderDisplayDocument")),
  ).toBe(MARKER);
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ browser }) => {
  expectCleanup(await seedFile("channel-folders-display-cleanup.sql"));
  await seedFile("channel-folders-display.sql");
  member = await login(browser, "e2euser_cfd_member");
  owner = await login(browser, "e2euser_cfd_owner");
});
test.afterEach(() => {
  for (const current of [member, owner])
    expect(current?.errors ?? [], "コンソールのエラー・未処理の例外").toEqual(
      [],
    );
});
test.afterAll(async () => {
  for (const current of [member, owner])
    if (current !== undefined) await current.context.close();
  expectCleanup(await seedFile("channel-folders-display-cleanup.sql"));
});

test("#419 2-7 AC-2: E2E-01 自部署はお知らせ先頭・フォルダ順・空・フォルダなしで、未参加の公開を出し非公開の名前とIDを隠し参加中の欄に重ねない（AC-3・AC-5・AC-6）", async () => {
  const page = opened(member).page;
  const own = ownSection(nav(page));
  await expect(
    own.getByRole("link", { name: JOINED, exact: true }),
  ).toBeVisible();
  await expect(
    own.getByRole("link", { name: PUBLIC, exact: true }),
  ).toBeVisible();
  await expect(
    own.getByText("チャンネルがありません", { exact: true }),
  ).toHaveCount(1);
  expect(await own.getByRole("link").allTextContents()).toEqual([
    ANNOUNCEMENT,
    JOINED,
    PUBLIC,
    DEDICATED,
  ]);
  const text = (await own.textContent()) ?? "";
  expect(text.indexOf("[E2E_TEST]共通連絡")).toBeLessThan(
    text.indexOf("[E2E_TEST]空"),
  );
  expect(text.indexOf("[E2E_TEST]空")).toBeLessThan(
    text.indexOf("フォルダなし"),
  );
  await expect(page.getByText(SECRET, { exact: true })).toHaveCount(0);
  expect(await page.locator("body").innerHTML()).not.toContain(SECRET_ID);
  const joined = nav(page)
    .getByText("参加中のチャンネル", { exact: true })
    .locator("..");
  for (const name of [ANNOUNCEMENT, JOINED, PUBLIC, DEDICATED])
    await expect(
      joined.getByRole("link", { name: roomLinkName(name) }),
    ).toHaveCount(0);
  await expect(
    nav(page).getByRole("link", { name: roomLinkName(JOINED) }),
  ).toHaveCount(1);
});

test("#419 2-7 AC-2: E2E-02 S-09で会社直属とD2のフォルダを選び、自部署の公開に参加すると再読み込みなしで参加済みと未読が反映される（AC-3）", async () => {
  const page = opened(member).page;
  await nav(page)
    .getByRole("link", { name: "チャンネルを探す", exact: true })
    .click();
  const filter = page.getByRole("combobox", { name: "部署", exact: true });
  await expect(
    filter.getByRole("option", { name: "会社直属", exact: true }),
  ).toHaveCount(1);
  await filter.selectOption("company");
  await expect(
    page
      .getByRole("main")
      .getByRole("heading", { name: "[E2E_TEST]会社のフォルダ", exact: true }),
  ).toBeVisible();
  await filter.selectOption(D2);
  await expect(
    page.getByRole("main").getByRole("heading", {
      name: "[E2E_TEST]他部署のフォルダ",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("main")
      .getByText("[E2E_TEST]会社のフォルダ", { exact: true }),
  ).toHaveCount(0);
  await filter.selectOption(D1);
  await markDocument(page);
  const joining = row(page, PUBLIC);
  await joining.getByRole("button", { name: /参加する/ }).click();
  await expect(joining.getByText("参加済み", { exact: true })).toBeVisible();
  await expect(joining.getByRole("button", { name: /参加する/ })).toHaveCount(
    0,
  );
  await expect(page.getByText(SECRET, { exact: true })).toHaveCount(0);
  expect(await page.locator("body").innerHTML()).not.toContain(SECRET_ID);
  await sameDocument(page);
  // 参加した後の他人の投稿で、左のメニューも未読の対象になったことを確かめる。
  const otherPage = opened(owner).page;
  await otherPage.goto(`/channels/${C2}`);
  await otherPage
    .getByRole("textbox", { name: "メッセージ", exact: true })
    .fill("[E2E_TEST]参加後の新着419");
  await otherPage.getByRole("button", { name: "送信", exact: true }).click();
  await expect(otherPage.getByRole("log")).toContainText(
    "[E2E_TEST]参加後の新着419",
  );
  await expect(
    ownSection(nav(page)).getByRole("link", {
      name: `${PUBLIC} 未読 1件`,
      exact: true,
    }),
  ).toBeVisible();
  await sameDocument(page);
});

test("#419 2-7 AC-1: E2E-03 自部署オーナーの管理入口はD1のS-32を開き、作ったフォルダが再読み込みなしで左にも出る", async () => {
  const page = opened(owner).page;
  await markDocument(page);
  await ownSection(nav(page))
    .getByRole("link", { name: "フォルダを管理", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/channel-folders\\?scope=${D1}$`));
  await expect(
    page.getByRole("combobox", { name: "管理対象", exact: true }),
  ).toHaveValue(D1);
  await page
    .getByRole("main")
    .getByRole("button", { name: "フォルダを作成", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "フォルダを作成",
    exact: true,
  });
  await dialog
    .getByLabel("フォルダ名", { exact: true })
    .fill("[E2E_TEST]追加419");
  await dialog.getByRole("button", { name: "作成", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    ownSection(nav(page)).getByText("[E2E_TEST]追加419", { exact: true }),
  ).toBeVisible();
  await sameDocument(page);
});

test("#419 2-7 AC-1: E2E-04 一般社員の自部署の欄にはフォルダを管理が無い", async () => {
  const page = opened(member).page;
  await expect(
    ownSection(nav(page)).getByRole("link", { name: roomLinkName(JOINED) }),
  ).toBeVisible();
  await expect(
    ownSection(nav(page)).getByRole("link", {
      name: "フォルダを管理",
      exact: true,
    }),
  ).toHaveCount(0);
});

test("#419 2-7 AC-2: E2E-05 375pxの同じ並びの自部署リンクと管理入口をクリック・Enterで選ぶとドロワーが閉じて移る（AC-1）", async () => {
  const page = opened(member).page;
  await page.setViewportSize({ width: 375, height: 667 });
  for (const action of ["click", "Enter"]) {
    await page.goto("/");
    await page
      .getByRole("button", { name: "メニューを開く", exact: true })
      .click();
    const drawer = page.getByRole("dialog", { name: "メニュー", exact: true });
    const own = ownSection(drawer);
    await expect(own.getByRole("link").first()).toHaveText(ANNOUNCEMENT);
    await expect(own.getByText("[E2E_TEST]空", { exact: true })).toBeVisible();
    const link = own.getByRole("link", { name: roomLinkName(JOINED) });
    if (action === "Enter") {
      await link.focus();
      await link.press("Enter");
    } else await link.click();
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/channels/${C1}$`));
    await expect(
      page
        .getByRole("main")
        .getByRole("heading", { name: JOINED, exact: true }),
    ).toBeVisible();
  }
  const ownerPage = opened(owner).page;
  await ownerPage.setViewportSize({ width: 375, height: 667 });
  for (const action of ["click", "Enter"]) {
    await ownerPage.goto("/");
    await ownerPage
      .getByRole("button", { name: "メニューを開く", exact: true })
      .click();
    const drawer = ownerPage.getByRole("dialog", {
      name: "メニュー",
      exact: true,
    });
    const link = ownSection(drawer).getByRole("link", {
      name: "フォルダを管理",
      exact: true,
    });
    if (action === "Enter") {
      await link.focus();
      await link.press("Enter");
    } else await link.click();
    await expect(drawer).toBeHidden();
    await expect(ownerPage).toHaveURL(
      new RegExp(`/channel-folders\\?scope=${D1}$`),
    );
  }
});

test("#419 2-7 AC-2: E2E-06 書きかけから自部署へ移るとドロワーを閉じ、離れる前の確認だけを出し編集を続けるへフォーカスする", async () => {
  const page = opened(member).page;
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(`/channels/${C5}`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("[E2E_TEST]自部署リンクの書きかけ419");
  for (const action of ["click", "Enter"]) {
    await page
      .getByRole("button", { name: "メニューを開く", exact: true })
      .click();
    const drawer = page.getByRole("dialog", { name: "メニュー", exact: true });
    const link = ownSection(drawer).getByRole("link", {
      name: roomLinkName(JOINED),
    });
    if (action === "Enter") {
      await link.focus();
      await link.press("Enter");
    } else await link.click();
    const confirm = page.getByRole("dialog", {
      name: /入力した内容は失われます/,
    });
    await expect(drawer).toBeHidden();
    await expect(confirm).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(
      confirm.getByRole("button", { name: "編集を続ける", exact: true }),
    ).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`/channels/${C5}$`));
    await confirm
      .getByRole("button", { name: "編集を続ける", exact: true })
      .click();
    await expect(confirm).toHaveCount(0);
    await expect(composer).toHaveValue("[E2E_TEST]自部署リンクの書きかけ419");
  }
});

test("#419 2-7 AC-2: E2E-07 後始末の対象17項目の残数がすべて0になる", async () => {
  for (const current of [member, owner])
    if (current !== undefined) await current.context.close();
  expectCleanup(await seedFile("channel-folders-display-cleanup.sql"));
});
