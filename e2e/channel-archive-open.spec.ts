// #500 AC-1・AC-2：チャンネルを開いている参加者の画面が、オーナーのアーカイブで、再読み込みなしに読むだけへ変わり、
// 本体と返信の書きかけが、送れないが選んでコピーできる欄に残ることを、実ブラウザで確かめる。
// サーバーの拒否（404）と、切り替えの後の送信の失敗の表示は、下の層のテストが持つ（ここでは重ねない）。
// 前提：e2e/seeds/channel-archive-open.sql。後始末は channel-archive-open-cleanup.sql（固定の ID だけ。残数 0 を確かめる）。
import { execFile } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const ROOM = "01JTE2E0000000000000050004";
const PARENT = "01JTE2E0000000000000050006";
const BODY_DRAFT = "[E2E_TEST] #500 本体の書きかけ";
const REPLY_DRAFT = "[E2E_TEST] #500 返信の書きかけ";

function seedFile(
  file: "channel-archive-open.sql" | "channel-archive-open-cleanup.sql",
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

async function cleanup() {
  const output = await seedFile("channel-archive-open-cleanup.sql");
  expect(output).not.toMatch(/"remaining_\w+":\s*[1-9]/);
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
  await seedFile("channel-archive-open.sql");
});
test.afterAll(cleanup);

test("#500 AC-1・AC-2: 開いている参加者の画面が、再読み込みなしで読むだけに変わり、本体と返信の書きかけが送れない形で残る", async ({
  page,
  browser,
  baseURL,
  watchConsole,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const context = await browser.newContext({ baseURL });
  const owner = await context.newPage();
  watchConsole(owner);
  try {
    await login(page, "e2euser_500_member");
    await login(owner, "e2euser_500_owner");
    await page.goto(`/channels/${ROOM}?thread=${PARENT}`);
    const thread = page.getByRole("region", { name: "スレッド" });
    const composer = page.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    const replyBox = thread.getByRole("textbox", {
      name: "返信",
      exact: true,
    });
    await composer.fill(BODY_DRAFT);
    await replyBox.fill(REPLY_DRAFT);
    let navigations = 0;
    page.on("framenavigated", () => {
      navigations += 1;
    });

    // オーナー：API で再認証してアーカイブする（画面の操作は channel-archive.spec.ts が確かめている）
    const origin = new URL(owner.url()).origin;
    const reauthenticated = await owner.request.post(
      "/api/auth/reauthenticate",
      { headers: { Origin: origin }, data: { password: PASSWORD } },
    );
    expect(reauthenticated.status()).toBe(200);
    const archived = await owner.request.post(`/api/channels/${ROOM}/delete`, {
      headers: { Origin: origin },
      data: { version: 1, reason: "[E2E_TEST]#500 の確認" },
    });
    expect(archived.status()).toBe(200);

    await expect(
      page.getByText(
        "このチャンネルはアーカイブされています。読むことだけできます",
      ),
    ).toBeVisible();
    await expect(
      page.getByText("公開チャンネル（アーカイブ中）"),
    ).toBeVisible();
    await expect(
      thread.getByText("このチャンネルは読み取り専用のため、返信できません"),
    ).toBeVisible();
    await expect(composer).toHaveCount(0);
    await expect(replyBox).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "送信", exact: true }),
    ).toHaveCount(0);

    // 本体の欄は、画面の並びでスレッドの欄より前にある
    const bodyCopy = page
      .getByRole("textbox", { name: "書きかけの文", exact: true })
      .first();
    const replyCopy = thread.getByRole("textbox", {
      name: "書きかけの文",
      exact: true,
    });
    await expect(bodyCopy).toHaveValue(BODY_DRAFT);
    await expect(replyCopy).toHaveValue(REPLY_DRAFT);
    for (const [box, text] of [
      [bodyCopy, BODY_DRAFT],
      [replyCopy, REPLY_DRAFT],
    ] as const) {
      await expect(box).not.toBeEditable();
      await box.focus();
      await page.keyboard.press("ControlOrMeta+A");
      expect(
        await box.evaluate((element) => {
          const area = element as HTMLTextAreaElement;
          return area.value.slice(area.selectionStart, area.selectionEnd);
        }),
      ).toBe(text);
    }
    expect(navigations).toBe(0);
  } finally {
    await context.close();
  }
});
