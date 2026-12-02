// #192 AC-2・AC-3・AC-4・AC-5・AC-7: 架空の専用管理者で画面からAPIとDBまで確認する。
import { execFile } from "node:child_process";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PREFIX = "[E2E_CLIENT_192]";
const initialName = `${PREFIX}testclient_alpha`;
const changedName = `${PREFIX}testclient_renamed`;
const LONG_NAME = "[E2E_CLIENT_412]WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW";

function seedFile(
  file: "clients.sql" | "clients-cleanup.sql",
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

test.beforeAll(async () => {
  await seedFile("clients-cleanup.sql");
  await seedFile("clients.sql");
});
test.afterAll(async () => {
  const output = await seedFile("clients-cleanup.sql");
  for (const field of [
    "remaining_clients_192",
    "remaining_clients_412",
    "remaining_clients_410",
    "remaining_cases_410",
    "remaining_sequences_410",
    "remaining_channels_410",
    "remaining_rooms_410",
    "remaining_case_departments_410",
    "remaining_case_members_410",
    "remaining_read_positions_410",
    "remaining_notifications_410",
    "remaining_audits_410",
    "remaining_search_410",
    "remaining_todos_410",
    "remaining_todo_events_410",
    "remaining_audits",
    "remaining_users",
    "remaining_sessions",
    "remaining_assignments",
    "remaining_read_positions",
    "remaining_reactions",
    "remaining_rate_limits",
  ]) {
    const values = [
      ...output.matchAll(new RegExp(`"${field}":\\s*(-?\\d+)`, "g")),
    ].map((match) => Number(match[1]));
    expect(values, `${field} の結果があり、残数が 0`).toEqual([0]);
  }
});

test("#410 AC-1・AC-2: E-1 管理者は未使用のコードを変え、案件で使う取引先には理由が出る", async ({
  page,
}) => {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill("e2euser_client_admin");
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/clients");
  await expect(page.getByRole("heading", { name: "取引先管理" })).toBeVisible();
  const used = page.getByRole("row", {
    name: /ECU.*\[E2E_CLIENT_410\]testclient_used/,
  });
  await expect(used).toBeVisible();
  await expect(used.getByText("案件で使用中のため変更不可")).toBeVisible();
  await expect(
    used.getByRole("button", {
      name: "[E2E_CLIENT_410]testclient_usedのコードを変更",
      exact: true,
    }),
  ).toHaveCount(0);
  const free = page.getByRole("row", {
    name: /ECT.*\[E2E_CLIENT_410\]testclient_free/,
  });
  await expect(free).toBeVisible();
  await page.evaluate(() =>
    Reflect.set(window, "__client410Document", "present"),
  );
  await free
    .getByRole("button", {
      name: "[E2E_CLIENT_410]testclient_freeのコードを変更",
      exact: true,
    })
    .click();
  const editor = page.getByRole("region", { name: "取引先コードの変更" });
  await expect(
    editor.getByRole("textbox", { name: "取引先コード" }),
  ).toHaveValue("ECT");
  await editor.getByRole("textbox", { name: "取引先コード" }).fill("ECV");
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" &&
      new URL(r.url()).pathname ===
        "/api/admin/clients/01JTE2E0000000000000003410/code",
  );
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(editor).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: /ECV.*\[E2E_CLIENT_410\]testclient_free/ }),
  ).toBeVisible();
  await expect(free).toHaveCount(0);
  expect(
    await page.evaluate(() => Reflect.get(window, "__client410Document")),
  ).toBe("present");
});

test("#192 AC-2・AC-3・AC-4・AC-5・AC-7: 管理者は画面で登録・部分検索・改名・無効化できる", async ({
  page,
}) => {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill("e2euser_client_admin");
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/clients");
  await expect(page.getByRole("heading", { name: "取引先管理" })).toBeVisible();

  const internal = page.getByRole("row", { name: /INT.*社内/ });
  await expect(internal).toBeVisible();
  await expect(
    internal.getByRole("button", { name: "無効にする" }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "取引先を登録" }).click();
  await page.getByRole("textbox", { name: "取引先コード" }).fill("EQA");
  await page.getByRole("textbox", { name: "取引先名" }).fill(initialName);
  await page.getByRole("button", { name: "登録", exact: true }).click();
  const created = page.getByRole("row", { name: /EQA/ });
  await expect(created).toContainText(initialName);

  await page
    .getByRole("searchbox", { name: "取引先を検索" })
    .fill("CLIENT_192");
  // #155：ヘッダーにもメッセージの検索のボタン「検索」があるため、画面の本文（main）の中に絞って押す
  await page
    .getByRole("main")
    .getByRole("button", { name: "検索", exact: true })
    .click();
  await expect(page.getByRole("row", { name: /EQA/ })).toBeVisible();

  await page
    .getByRole("row", { name: /EQA/ })
    .getByRole("button", { name: "名前を変更" })
    .click();
  await page.getByRole("textbox", { name: "取引先名" }).fill(changedName);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("row", { name: /EQA/ })).toContainText(
    changedName,
  );

  await page
    .getByRole("row", { name: /EQA/ })
    .getByRole("button", { name: "無効にする" })
    .click();
  await expect(page.getByRole("row", { name: /EQA/ })).toContainText("無効");
  await expect(
    page
      .getByRole("row", { name: /EQA/ })
      .getByRole("button", { name: "無効にする" }),
  ).toHaveCount(0);
});

test("#412 AC-1・AC-2: 狭い幅では、空白の無い 50 文字の名前の取引先もカードで出て、横のスクロールなしで操作でき、広い幅では表で出る", async ({
  page,
}) => {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page
    .getByLabel("ユーザーID", { exact: true })
    .fill("e2euser_client_admin");
  await page.getByLabel("パスワード", { exact: true }).fill("TestPass123!");
  await page.getByRole("button", { name: "ログイン" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/clients");
  await expect(page.getByRole("heading", { name: "取引先管理" })).toBeVisible();
  const row = page.getByRole("row", { name: /EWR/ });
  const head = page.getByRole("main").locator("thead");
  const rename = row.getByRole("button", {
    name: `${LONG_NAME}の名前を変更`,
    exact: true,
  });
  const deactivate = row.getByRole("button", {
    name: `${LONG_NAME}を無効にする`,
    exact: true,
  });

  await page.setViewportSize({ width: 375, height: 800 });
  await expect(row).toContainText(LONG_NAME);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await expect
    .poll(() =>
      head.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          position: style.position,
          width: style.width,
          clipped:
            style.clip === "rect(0px, 0px, 0px, 0px)" ||
            style.clipPath === "inset(50%)",
        };
      }),
    )
    .toEqual({ position: "absolute", width: "1px", clipped: true });
  await expect(row).toHaveCSS("display", "block");
  await expect(page.getByRole("columnheader")).toHaveCount(4);
  await row.scrollIntoViewIfNeeded();
  const bounds = await row.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
  await expect(rename).toHaveText("名前を変更");
  await expect(rename).toBeInViewport();
  await rename.click();
  await expect(
    page.getByRole("textbox", { name: "取引先名", exact: true }),
  ).toHaveValue(LONG_NAME);
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "取引先名の変更" }),
  ).toHaveCount(0);
  await row.scrollIntoViewIfNeeded();
  await expect(deactivate).toHaveText("無効にする");
  await expect(deactivate).toBeInViewport();
  await expect(deactivate).toBeEnabled();
  await deactivate.click({ trial: true });

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(head).not.toHaveCSS("position", "absolute");
  await expect(row).toHaveCSS("display", "table-row");
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await row.scrollIntoViewIfNeeded();
  await expect(rename).toBeInViewport();
  await expect(deactivate).toBeInViewport();
});
