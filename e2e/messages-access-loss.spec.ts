import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import { allowConsoleError, expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const CHANNEL = "E2E_TEST_505_private";
const ROOM = "01JTE2E0000000000000050508";
const PARENT = "01JTE2E0000000000000050509";
const PARENT_BODY = "[E2E_TEST]#505 親の投稿";
const REPLY_BODY = "[E2E_TEST]#505 返信の投稿";
const PASSWORD = "TestPass123!";
const run = promisify(execFile);

function seedFile(
  file: "messages-access-loss.sql" | "messages-access-loss-cleanup.sql",
) {
  return run(
    process.execPath,
    ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
    { windowsHide: true },
  );
}

async function cleanup() {
  const { stdout } = await seedFile("messages-access-loss-cleanup.sql");
  for (const result of [
    "rooms",
    "messages",
    "events",
    "notifications",
    "users",
    "departments",
  ]) {
    expect(stdout).toMatch(new RegExp(`"remaining_${result}":\\s*0\\b`));
  }
}

async function login(page: Page, loginId: string) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

test.beforeAll(async () => {
  await cleanup();
  await seedFile("messages-access-loss.sql");
});
test.afterAll(cleanup);

test("#505 C-240-5: アーカイブすると参加者のチャンネルとスレッド一覧から閲覧中の本文が消える", async ({
  page: admin,
  browser,
  baseURL,
  watchConsole,
}) => {
  const contextA = await browser.newContext({ baseURL });
  const contextB = await browser.newContext({ baseURL });
  try {
    const a = await contextA.newPage();
    const b = await contextB.newPage();
    for (const page of [a, b]) {
      watchConsole(page);
      allowConsoleError(
        page,
        /Failed to load resource: the server responded with a status of 404/,
        "アーカイブ後の部屋とスレッドの定期取得が拒否される",
      );
    }
    await login(admin, "e2euser_505_admin");
    await login(a, "e2euser_505_a");
    await login(b, "e2euser_505_b");
    const detailPath = `/channels/${ROOM}?thread=${PARENT}`;
    await a.goto(detailPath);
    await expect(
      a.getByRole("heading", { name: CHANNEL, exact: true }),
    ).toBeVisible();
    await expect(a.getByText(REPLY_BODY, { exact: true })).toBeVisible();
    await b.goto("/threads");
    await b.getByRole("link", { name: /#505 親の投稿/ }).click();
    await expect(b.getByText(REPLY_BODY, { exact: true })).toBeVisible();

    await admin.goto(`/channels/${ROOM}`);
    allowConsoleError(
      admin,
      /Failed to load resource: the server responded with a status of 404/,
      "自分でアーカイブした直後にチャンネルの定期取得が拒否されうる",
    );
    await admin.getByRole("button", { name: `${CHANNEL}の操作` }).click();
    await admin.getByRole("menuitem", { name: "アーカイブ" }).click();
    const archive = admin.getByRole("dialog", { name: /アーカイブしますか/ });
    await archive.getByLabel(/理由/).fill("[E2E_TEST]#505 閲覧中のアーカイブ");
    await archive
      .getByRole("button", { name: "アーカイブ", exact: true })
      .click();
    const reauth = admin.getByRole("dialog", { name: "再認証" });
    await reauth.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
    await reauth.getByRole("button", { name: "再認証", exact: true }).click();
    await expect(
      admin.getByText("アーカイブしました", { exact: true }),
    ).toBeVisible();

    await expect(a).toHaveURL(/\/channels$/);
    await expect(
      a.getByText(
        "このチャンネルを表示できなくなったため、チャンネルの一覧に移りました",
      ),
    ).toBeVisible();
    await expect(a.getByText(REPLY_BODY, { exact: true })).toHaveCount(0);
    await a.goBack();
    await expect(a).toHaveURL(/\/$/);
    await expect(a.getByText(PARENT_BODY, { exact: true })).toHaveCount(0);
    await expect(b).toHaveURL(/\/threads$/);
    await expect(
      b.getByText("このスレッドを表示できなくなったため、閉じました"),
    ).toBeVisible();
    await expect(b.getByRole("region", { name: "スレッド" })).toHaveCount(0);
    await expect(b.getByRole("link", { name: /#505 親の投稿/ })).toHaveCount(0);
  } finally {
    await Promise.all([contextA.close(), contextB.close()]);
  }
});
