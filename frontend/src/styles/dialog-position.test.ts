// #523 AC-2・AC-3: モーダルの <dialog> を画面の中央に出す決まりが、全体の CSS（index.css）の1か所にあること。
// 原因：Tailwind の preflight が全要素に `margin: 0` を当て、<dialog> の既定の `margin: auto`（中央寄せ）を消していた。
// jsdom では位置を測れないため、決まりの有無はここで、実際の位置は e2e/dialog-position.spec.ts で確かめる。
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// テストはリポジトリのルートで実行される（vitest.config.ts の位置）
const css = readFileSync("frontend/src/styles/index.css", "utf8");

// `dialog:modal { ... }` の中身を取り出す（コメントは除く）
function modalDialogRule(source: string): string | undefined {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "");
  return /dialog:modal\s*\{([^}]*)\}/.exec(withoutComments)?.[1];
}

describe("#523 モーダルのダイアログの位置", () => {
  it("#523 AC-2: index.css に dialog:modal の決まりがある", () => {
    expect(modalDialogRule(css)).toBeDefined();
  });

  it("#523 AC-2: dialog:modal の margin は auto（画面の中央に寄せる）", () => {
    const rule = modalDialogRule(css) ?? "";
    expect(rule).toMatch(/margin\s*:\s*auto\s*;?/);
  });
});
