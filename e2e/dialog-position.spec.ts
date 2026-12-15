// #523 AC-1・AC-2・AC-3：モーダルの <dialog>（確認・再認証のダイアログ）が、画面の中央に出ることを実ブラウザで確かめる。
// 原因：Tailwind の preflight が全要素に `margin: 0` を当て、<dialog> の既定の `margin: auto`（中央寄せ）を消していた。
// 確認・再認証のダイアログ（CaseConfirmDialog・ReauthDialog ほか39個）は、同じクラス（中央寄せの指定なし）の <dialog> を showModal() で開く。
// すでに位置を決めている例外：部署の無効化（m-auto）、全画面の覆い（AccessLossBoundary の2つ。m-0）、スマートフォンのメニュー（Drawer。左端に付けるため m-0。e2e/drawer-position.spec.ts）。
// ここでは、共通のクラスを持つ <dialog> を /login の画面の上に作って開き、位置だけを測る（データ・ログイン不要。値はすべて架空）。
// 確かめるブラウザは Chromium。幅は 1280px（パソコン）と 375px（スマートフォン）。
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

// 確認・再認証のダイアログと同じクラス。Tailwind は、ソースにあるクラスだけを CSS に入れる
const COMMON_DIALOG_CLASS =
  "w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay";

const SIZES = [
  { name: "パソコン", width: 1280, height: 800 },
  { name: "スマートフォン", width: 375, height: 700 },
];

async function openCommonDialog(page: Page) {
  await page.evaluate((className) => {
    const dialog = document.createElement("dialog");
    dialog.id = "e2e-position-dialog";
    dialog.setAttribute("aria-label", "[E2E_TEST] 位置の確認");
    dialog.className = className;
    const heading = document.createElement("h2");
    heading.textContent = "[E2E_TEST] 位置の確認";
    dialog.appendChild(heading);
    document.body.appendChild(dialog);
    dialog.showModal();
  }, COMMON_DIALOG_CLASS);
}

for (const size of SIZES) {
  test(`#523 AC-2: モーダルのダイアログは、${size.name}の幅（${size.width}px）で画面の中央に出る`, async ({
    page,
  }) => {
    allowSessionCheck401(page);
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto("/login");
    await openCommonDialog(page);

    const dialog = page.locator("#e2e-position-dialog");
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    if (box === null) throw new Error("ダイアログの位置を取得できません");

    // 中央からのずれが 2px 以内（端数の丸めを許す）
    const dx = box.x + box.width / 2 - size.width / 2;
    const dy = box.y + box.height / 2 - size.height / 2;
    expect(Math.abs(dx)).toBeLessThanOrEqual(2);
    expect(Math.abs(dy)).toBeLessThanOrEqual(2);
  });
}
