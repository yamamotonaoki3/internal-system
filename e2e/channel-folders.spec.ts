// #418 2-7: S-32 の主な操作と権限を、架空の専用利用者・部署で確かめる。
import { execFile } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
import { allowConsoleError, expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const DEPARTMENT = "01JTE2E4180000000000000D01";
const INACTIVE_DEPARTMENT = "01JTE2E4180000000000000D02";
const CHANNEL = "01JTE2E4180000000000000C01";
const CHANNEL_NAME = "E2E_TEST_418_private";
const FIRST_FOLDER = "[E2E_TEST] 共通連絡";
const SECOND_FOLDER = "[E2E_TEST] 案件系";
const RENAMED_FOLDER = "[E2E_TEST] 案件連絡";
const DOCUMENT_MARKER = "channel-folders-418";

function seedFile(
  file: "channel-folders.sql" | "channel-folders-cleanup.sql",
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

function expectCleanup(output: string): void {
  for (const field of [
    "remaining_folder_items",
    "remaining_folders",
    "remaining_channels",
    "remaining_rooms",
    "remaining_memberships",
    "remaining_read_positions",
    "remaining_notifications",
    "remaining_audits",
    "remaining_sessions",
    "remaining_assignments",
    "remaining_users",
    "remaining_departments",
  ]) {
    const values = [
      ...output.matchAll(new RegExp(`"${field}":\\s*(-?\\d+)`, "g")),
    ].map((match) => Number(match[1]));
    expect(values, `${field} の結果があり、残数が 0`).toEqual([0]);
  }
}

async function login(page: Page, loginId: string): Promise<void> {
  allowSessionCheck401(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  // login.sql の架空の共通 fixture だけに使う固定値。本物の認証情報ではない。
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function openManager(page: Page): Promise<void> {
  await page.getByText("部署", { exact: true }).first().click();
  await page
    .getByRole("link", { name: "共通フォルダ", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/\/channel-folders(?:\?|$)/);
  await expect(
    page.getByRole("heading", { name: "共通フォルダ", exact: true }),
  ).toBeVisible();
  await page.evaluate((marker) => {
    Reflect.set(window, "__channelFoldersDocument", marker);
  }, DOCUMENT_MARKER);
}

async function expectSameDocument(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => Reflect.get(window, "__channelFoldersDocument")),
  ).toBe(DOCUMENT_MARKER);
  await expect(
    page.getByRole("dialog", { name: "再認証", exact: true }),
  ).toHaveCount(0);
}

function folderRegion(page: Page, name: string): Locator {
  return page.getByRole("main").getByRole("region", {
    name: `フォルダ「${name}」`,
    exact: true,
  });
}

function readFolderId(value: unknown): string {
  if (
    typeof value !== "object" ||
    value === null ||
    !("id" in value) ||
    typeof value.id !== "string"
  ) {
    throw new Error("フォルダの作成応答に ID がありません");
  }
  return value.id;
}

async function createFolder(
  page: Page,
  scope: string,
  name: string,
): Promise<string> {
  await page
    .getByRole("button", { name: "フォルダを作成", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "フォルダを作成",
    exact: true,
  });
  await dialog.getByLabel("フォルダ名", { exact: true }).fill(name);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        (scope === "company"
          ? "/api/company/channel-folders"
          : `/api/departments/${scope}/channel-folders`),
  );
  await dialog.getByRole("button", { name: "作成", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const body: unknown = await response.json();
  await expect(dialog).toHaveCount(0);
  await expect(folderRegion(page, name)).toBeVisible();
  await expectSameDocument(page);
  return readFolderId(body);
}

async function putChannel(
  page: Page,
  folder: string,
  folderId: string,
): Promise<void> {
  await page
    .getByRole("button", { name: "チャンネルをフォルダに入れる", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "チャンネルをフォルダに入れる",
    exact: true,
  });
  await expect(
    dialog.getByLabel("チャンネル", { exact: true }).getByRole("option", {
      name: /部署418のお知らせ/,
    }),
  ).toHaveCount(0);
  await dialog.getByLabel("チャンネル", { exact: true }).selectOption(CHANNEL);
  await dialog.getByLabel("フォルダ", { exact: true }).selectOption(folderId);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname ===
        `/api/channel-folders/${folderId}/channels/${CHANNEL}`,
  );
  await dialog.getByRole("button", { name: "入れる", exact: true }).click();
  expect((await saved).status()).toBe(204);
  await expect(dialog).toHaveCount(0);
  await expect(
    folderRegion(page, folder).getByText(CHANNEL_NAME, { exact: true }),
  ).toBeVisible();
  await expectSameDocument(page);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  expectCleanup(await seedFile("channel-folders-cleanup.sql"));
  await seedFile("channel-folders.sql");
});

test.afterAll(async () => {
  expectCleanup(await seedFile("channel-folders-cleanup.sql"));
});

test("#418 2-7 AC-1・AC-2・AC-4〜AC-9: E2E01 オーナーが作成・投入・移動・改名・並べ替え・削除し、再読み込みなしで表示が変わる", async ({
  page,
}) => {
  await login(page, "e2euser_418_owner");
  const outsideScopeRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      path === "/api/admin/departments" ||
      path.startsWith("/api/company/channel-folders")
    ) {
      outsideScopeRequests.push(path);
    }
  });
  await openManager(page);
  await expect(page.getByLabel("管理対象", { exact: true })).toHaveValue(
    DEPARTMENT,
  );
  await expect(
    page.getByLabel("管理対象", { exact: true }).getByRole("option"),
  ).toHaveText(["[E2E_TEST] 部署418"]);

  const firstId = await createFolder(page, DEPARTMENT, FIRST_FOLDER);
  const secondId = await createFolder(page, DEPARTMENT, SECOND_FOLDER);
  const unfiled = page.getByRole("region", {
    name: "フォルダなし",
    exact: true,
  });
  await expect(unfiled.getByText(CHANNEL_NAME, { exact: true })).toBeVisible();
  await putChannel(page, FIRST_FOLDER, firstId);
  await expect(unfiled.getByText(CHANNEL_NAME, { exact: true })).toHaveCount(0);
  await putChannel(page, SECOND_FOLDER, secondId);
  await expect(
    folderRegion(page, FIRST_FOLDER).getByText(CHANNEL_NAME, { exact: true }),
  ).toHaveCount(0);

  await page
    .getByRole("button", {
      name: `フォルダ「${SECOND_FOLDER}」の名前を変更`,
      exact: true,
    })
    .click();
  const rename = page.getByRole("dialog", {
    name: `フォルダ「${SECOND_FOLDER}」の名前を変更`,
    exact: true,
  });
  await rename.getByLabel("フォルダ名", { exact: true }).fill(RENAMED_FOLDER);
  const renamed = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/channel-folders/${secondId}`,
  );
  await rename.getByRole("button", { name: "保存", exact: true }).click();
  expect((await renamed).status()).toBe(200);
  await expect(rename).toHaveCount(0);
  await expect(folderRegion(page, SECOND_FOLDER)).toHaveCount(0);
  await expect(
    folderRegion(page, RENAMED_FOLDER).getByText(CHANNEL_NAME, { exact: true }),
  ).toBeVisible();
  await expectSameDocument(page);

  const folderHeadings = page
    .getByRole("main")
    .getByRole("region", { name: /^フォルダ「/ })
    .getByRole("heading");
  await expect(folderHeadings).toHaveText([FIRST_FOLDER, RENAMED_FOLDER]);
  const moved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/channel-folders/${secondId}/move`,
  );
  await page
    .getByRole("button", {
      name: `フォルダ「${RENAMED_FOLDER}」を上へ`,
      exact: true,
    })
    .click();
  expect((await moved).status()).toBe(200);
  await expect(folderHeadings).toHaveText([RENAMED_FOLDER, FIRST_FOLDER]);
  await expectSameDocument(page);

  await page
    .getByRole("button", {
      name: `フォルダ「${RENAMED_FOLDER}」を削除`,
      exact: true,
    })
    .click();
  const deletion = page.getByRole("dialog", {
    name: `フォルダ「${RENAMED_FOLDER}」を削除`,
    exact: true,
  });
  await expect(deletion).toBeVisible();
  const deleted = page.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname === `/api/channel-folders/${secondId}`,
  );
  await deletion.getByRole("button", { name: "削除する", exact: true }).click();
  expect((await deleted).status()).toBe(204);
  await expect(deletion).toHaveCount(0);
  await expect(folderRegion(page, RENAMED_FOLDER)).toHaveCount(0);
  await expect(folderRegion(page, FIRST_FOLDER)).toBeVisible();
  await expect(unfiled.getByText(CHANNEL_NAME, { exact: true })).toBeVisible();
  await expectSameDocument(page);
  expect(outsideScopeRequests).toEqual([]);
});

test("#418 2-7 AC-1: E2E02 一般社員には入口がなく、直接開いても権限エラーで管理APIは403になる", async ({
  page,
}) => {
  await login(page, "e2euser_418_member");
  await expect(
    page.getByRole("link", { name: "共通フォルダ", exact: true }),
  ).toHaveCount(0);
  allowConsoleError(
    page,
    /Failed to load resource: the server responded with a status of 403/,
    "一般社員による共通フォルダ管理の直接アクセスを拒否するため",
  );
  await page.goto(`/channel-folders?scope=${DEPARTMENT}`);
  await expect(
    page.getByText("この画面を使う権限がありません", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "フォルダを作成", exact: true }),
  ).toHaveCount(0);
  const denied = await page.request.get(
    `/api/departments/${DEPARTMENT}/channel-folders?view=manage`,
  );
  expect(denied.status()).toBe(403);
});

test("#418 2-7 AC-1・AC-6・AC-8: E2E03 全体管理者は会社直属と無効部署の共通フォルダを作れる", async ({
  page,
}) => {
  await login(page, "e2euser_418_admin");
  await openManager(page);
  const scope = page.getByLabel("管理対象", { exact: true });
  await scope.selectOption("company");
  await expect(page).toHaveURL(/\/channel-folders\?scope=company$/);
  await createFolder(page, "company", "[E2E_TEST] 会社直属418");
  await expect(
    scope.getByRole("option", {
      name: "[E2E_TEST] 無効部署418（無効）",
      exact: true,
    }),
  ).toHaveCount(1);
  await scope.selectOption(INACTIVE_DEPARTMENT);
  await expect(page).toHaveURL(
    new RegExp(`/channel-folders\\?scope=${INACTIVE_DEPARTMENT}$`),
  );
  await expect(folderRegion(page, "[E2E_TEST] 会社直属418")).toHaveCount(0);
  await createFolder(page, INACTIVE_DEPARTMENT, "[E2E_TEST] 無効部署418の連絡");
  await expectSameDocument(page);
});

test("#418 2-7 AC-1・AC-7: E2E04 専用データを後始末するとフォルダ・関連行・利用者・部署がすべて0件になる", async () => {
  expectCleanup(await seedFile("channel-folders-cleanup.sql"));
});
