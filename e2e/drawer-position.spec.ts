// #523（PR #548 のレビューの指摘）：スマートフォンのメニュー（Drawer）は、画面の左端に付いたまま開くこと。
// Drawer は showModal() で開く <dialog> で、`fixed inset-y-0 left-0` で端に寄せる。index.css の dialog:modal { margin: auto }（中央寄せ）が
// 効くと、左端から中央へずれる。端に寄せる <dialog> は部品側で m-0 を明示する（ユーティリティが base の層より優先される）。
// 前提：pretest:e2e が流す e2e/seeds/login.sql（架空の利用者 e2euser_login_001）。確かめるブラウザは Chromium。
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const LOGIN_ID = "e2euser_login_001";
const HEIGHT = 800;

async function openHome(page: Page, width: number) {
  allowSessionCheck401(page);
  await page.setViewportSize({ width, height: HEIGHT });
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(LOGIN_ID);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("ホーム");
}

// 768px 未満（スマートフォン表示）の両端：狭い側と、境界の直前
for (const width of [375, 767]) {
  test(`#523 レビュー指摘: スマートフォンのメニュー（Drawer）は、${width}px の幅で左端に付いて開き、右側の外側のクリックで閉じる`, async ({
    page,
  }) => {
    await openHome(page, width);
    const opener = page.getByRole("button", { name: "メニューを開く" });
    await opener.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    const box = await dialog.boundingBox();
    if (box === null) throw new Error("Drawer の位置を取得できません");
    // 左端が 0px 付近（端数の丸めを許す）。上下も画面いっぱい
    expect(Math.abs(box.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.height - HEIGHT)).toBeLessThanOrEqual(1);
    // 幅は画面の 4/5 と max-w-xs（20rem = 320px）の小さいほう
    expect(
      Math.abs(box.width - Math.min(width * 0.8, 320)),
    ).toBeLessThanOrEqual(1);

    // 右側（Drawer の外）のクリックで閉じる
    const x = width - 3;
    const y = HEIGHT / 2;
    const target = await page.evaluate(
      ([px, py]) => document.elementFromPoint(px ?? 0, py ?? 0)?.tagName,
      [x, y],
    );
    expect(target, "画面の右端に Drawer の外側（backdrop）がある").toBe(
      "DIALOG",
    );
    await page.mouse.click(x, y);
    await expect(dialog).toHaveCount(0);
  });
}
