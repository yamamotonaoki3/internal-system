import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { allowConsoleError, expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const PUBLIC_ROOM = "01JTE2E0000000000000049906";
const DELETE_ROOM = "01JTE2E0000000000000049908";
const PRIVATE_ROOM = "01JTE2E0000000000000049907";
const PUBLIC_NAME = "E2E_TEST_499_pub";
const PRIVATE_NAME = "E2E_TEST_499_private";
const HIDDEN_NAME = "E2E_TEST_499b_hidden";
const DELETE_NAME = "E2E_TEST_499_delete";
const PUBLIC_TERM = "公開桔梗九九";
const PRIVATE_TERM = "非公開紫陽花九九";
const DELETE_BODY = "[E2E_TEST] 削除予定の山茶花九九";

function runLocal(args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", ...args],
      { windowsHide: true },
      (error, output) => (error ? reject(error) : resolve(output)),
    );
  });
}

async function cleanup() {
  const output = await runLocal([
    "seed-file",
    "e2e/seeds/channel-archive-read-cleanup.sql",
  ]);
  const counts = [...output.matchAll(/"remaining_\w+":\s*(\d+)/g)];
  expect(counts.map((row) => Number(row[1]))).toEqual(Array(22).fill(0));
}

async function login(
  page: Page,
  role: "admin" | "owner" | "member" | "outsider" | "499b_member",
) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill(
      role === "499b_member" ? "e2euser_499b_member" : `e2euser_499_${role}`,
    );
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function search(page: Page, term: string) {
  const form = page
    .getByRole("banner")
    .getByRole("search", { name: "メッセージの検索" });
  await form.getByRole("searchbox", { name: "検索する言葉" }).fill(term);
  await form
    .getByRole("button", { name: "メッセージを検索", exact: true })
    .click();
  await expect(page).toHaveURL(
    (url) => url.pathname === "/search" && url.searchParams.get("q") === term,
  );
}

test.beforeAll(async () => {
  await cleanup();
  await runLocal(["seed-file", "e2e/seeds/channel-archive-read.sql"]);
  await runLocal(["search-reindex"]);
});

test("#499 2-6 AC-6（AC-1）: 一般社員はアーカイブ一覧から読めるチャンネルを開ける", async ({
  page,
}) => {
  await login(page, "499b_member");
  await page
    .getByRole("navigation", { name: "メインメニュー" })
    .getByRole("link", { name: "アーカイブ", exact: true })
    .click();
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { name: "アーカイブ", exact: true }),
  ).toBeVisible();
  const publicRow = main.getByRole("row").filter({ hasText: PUBLIC_NAME });
  await expect(
    publicRow.getByRole("link", { name: /^E2E_TEST_499_pub/ }),
  ).toBeVisible();
  await expect(
    publicRow.getByRole("cell", { name: "―", exact: true }),
  ).toBeVisible();
  await expect(publicRow).not.toContainText("[E2E_TEST]#499 理由");
  const privateRow = main.getByRole("row").filter({ hasText: PRIVATE_NAME });
  await expect(privateRow).toContainText("[E2E_TEST]#499 理由");
  await expect(main.getByText(HIDDEN_NAME)).toHaveCount(0);
  await expect(main.getByRole("button", { name: /復元|削除/ })).toHaveCount(0);
  await privateRow.getByRole("link", { name: PRIVATE_NAME }).click();
  await expect(page).toHaveURL(new RegExp(`/channels/${PRIVATE_ROOM}$`));
  await expect(main.getByRole("log")).toContainText(PRIVATE_TERM);
  await expect(
    main.getByText(
      "このチャンネルはアーカイブされています。読むことだけできます",
    ),
  ).toBeVisible();
});
test.afterAll(cleanup);

test("#499 2-6 AC-6（AC-2）: 未参加の社員が公開のアーカイブを検索し、読むだけの画面を開ける", async ({
  page,
}) => {
  await login(page, "outsider");
  await search(page, PRIVATE_TERM);
  await expect(page.getByText("一致するメッセージはありません")).toBeVisible();
  await search(page, PUBLIC_TERM);
  await page
    .getByRole("list", { name: "検索結果の一覧" })
    .locator(":scope > li")
    .filter({ hasText: PUBLIC_TERM })
    .getByRole("link")
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/channels/${PUBLIC_ROOM}\\?thread=`),
  );
  const main = page.getByRole("main");
  await expect(main.getByRole("log", { name: "メッセージ一覧" })).toContainText(
    PUBLIC_TERM,
  );
  const thread = main.getByRole("region", { name: "スレッド" });
  await expect(
    thread.getByText("このチャンネルは読み取り専用のため、返信できません"),
  ).toBeVisible();
  await expect(main.getByText("公開チャンネル（アーカイブ中）")).toBeVisible();
  await expect(
    main.getByText(
      "このチャンネルはアーカイブされています。読むことだけできます",
    ),
  ).toBeVisible();
  await expect(
    main.getByRole("textbox", { name: "メッセージ", exact: true }),
  ).toHaveCount(0);
  await expect(
    main.getByRole("button", { name: "参加する", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("navigation")
      .getByRole("link", { name: new RegExp(PUBLIC_NAME) }),
  ).toHaveCount(0);
});

test("#499 2-6 AC-6（AC-3）: オーナーが名前を変えると、再読み込みなしで見出しが変わる", async ({
  page,
}) => {
  await login(page, "owner");
  await page.goto(`/channels/${PUBLIC_ROOM}`);
  await page.getByRole("button", { name: `${PUBLIC_NAME}の操作` }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveCount(1);
  await menu.getByRole("menuitem", { name: "名前・説明を編集" }).click();
  const edit = page.getByRole("dialog", { name: /編集/ });
  const updated = "E2E_TEST_499_pub_edited";
  await edit.getByLabel(/名前/).fill(updated);
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: updated }),
  ).toBeVisible();
});

test("#499 2-6 AC-7（#498 U-8 A）: 読んでいるアーカイブが削除されると、開いた画面から本文が消える", async ({
  page,
  browser,
  baseURL,
  watchConsole,
}) => {
  await login(page, "admin");
  const context = await browser.newContext({ baseURL });
  try {
    const reader = await context.newPage();
    watchConsole(reader);
    const messagesPath = `/api/rooms/${DELETE_ROOM}/messages`;
    const marksPath = `/api/rooms/${DELETE_ROOM}/change-request-marks`;
    const deniedReads: { path: string; method: string }[] = [];
    reader.on("response", (response) => {
      if (response.status() === 404) {
        deniedReads.push({
          path: new URL(response.url()).pathname,
          method: response.request().method(),
        });
      }
    });
    await login(reader, "member");
    await reader.goto(`/channels/${DELETE_ROOM}`);
    await expect(reader.getByRole("log").getByText(DELETE_BODY)).toBeVisible();
    await page.goto("/archive");
    await page
      .getByRole("button", { name: `チャンネル「${DELETE_NAME}」を削除` })
      .click();
    const dialog = page.getByRole("dialog", {
      name: `チャンネル「${DELETE_NAME}」を削除しますか`,
    });
    await dialog
      .getByRole("textbox", { name: "理由" })
      .fill("[E2E_TEST] #499 削除の確認");
    await dialog.getByRole("button", { name: "削除", exact: true }).click();
    const reauth = page.getByRole("dialog", { name: "再認証" });
    await reauth.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
    const accepted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/admin/channels/${DELETE_ROOM}/purge`,
    );
    const denied = reader.waitForResponse(
      (response) =>
        response.status() === 404 &&
        new URL(response.url()).pathname === messagesPath,
    );
    allowConsoleError(
      reader,
      /Failed to load resource: the server responded with a status of 404/,
      "削除確定後に開いている部屋の取得が404になるため",
    );
    await reauth.getByRole("button", { name: "再認証", exact: true }).click();
    expect((await accepted).status()).toBe(202);
    expect(await (await denied).json()).toMatchObject({
      code: "CHANNEL_DELETED",
    });
    await expect(
      reader.getByText("このチャンネルは削除されました"),
    ).toBeVisible();
    await expect(
      reader.getByRole("link", { name: "チャンネル一覧へ戻る" }),
    ).toBeVisible();
    await expect(reader.getByText(DELETE_BODY)).toHaveCount(0);
    expect(deniedReads).toContainEqual({ path: messagesPath, method: "GET" });
    expect(
      deniedReads.every(
        ({ path, method }) =>
          method === "GET" && (path === messagesPath || path === marksPath),
      ),
    ).toBe(true);
  } finally {
    await context.close();
  }
});
