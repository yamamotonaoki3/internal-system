// #551（151-b）ログインの世代の照らし合わせ（下書きの消去・ほかのタブへの合図の直前の判定）。
// 期待値は login-generation.ts の説明と、質問48 の利用者の回答 A（2026-12-17：見分けられないときは下書きを消さず、残っている可能性を知らせる）から決める：
//   - 控えが無い（null）、または控えた時に保存先を読めなかったときは、いまの世代が読めても「見分けられない（unknown）」。別のログインとは答えない
//   - 2つの控えのどちらかが控え無し・読めなかった値なら、別のログインとは分からない。両方が読めて違うときだけ別のログイン
//   - このタブで前の世代を消せなかったことが無ければ、下書きを書く前の確かめは世代を書き換えない（ほかのタブの操作を、別のログインと取り違えない）
// 保存先の読み取りの拒否は、jsdom の Storage の getItem を SecurityError で断る形で作る。データは架空。
import { afterEach, describe, expect, it, vi } from "vitest";

const GENERATION_KEY = "internal-system:login-generation:v1";
const CURRENT = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";

type Generation = typeof import("./login-generation");

afterEach(() => {
  vi.restoreAllMocks();
});

async function freshModule(): Promise<Generation> {
  vi.resetModules();
  return import("./login-generation");
}

/** 保存先の読み取りを拒まれた状態で控えた世代（読めなかった値） */
function captureWhileRefused(generation: Generation): string | null {
  const refuse = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(() => {
      throw new DOMException("[UNIT_TEST]551拒否", "SecurityError");
    });
  const captured = generation.captureLoginGeneration();
  refuse.mockRestore();
  return captured;
}

describe("#551 控えた世代と、既に読んだいまの世代の照らし合わせ", () => {
  it("#551 質問48: 控えが無い（null）ときは、いまの世代が読めても、見分けられない（unknown）", async () => {
    const generation = await freshModule();
    expect(generation.compareLoginGeneration(null, CURRENT)).toBe("unknown");
    expect(generation.compareLoginGeneration(null, null)).toBe("unknown");
  });

  it("#551 質問48: 控えた時に保存先を読めなかったときは、いまの世代が読めても、見分けられない（unknown）", async () => {
    const generation = await freshModule();
    const captured = captureWhileRefused(generation);
    expect(captured).not.toBeNull();
    expect(captured).not.toBe(CURRENT);
    expect(generation.compareLoginGeneration(captured, CURRENT)).toBe(
      "unknown",
    );
  });

  it("#551 対照: 控えといまが両方読めるときは、同じなら same、違えば changed", async () => {
    const generation = await freshModule();
    expect(generation.compareLoginGeneration(CURRENT, CURRENT)).toBe("same");
    expect(generation.compareLoginGeneration(OTHER, CURRENT)).toBe("changed");
  });
});

describe("#551 2つの控えが別のログインのものと分かるか", () => {
  it("#551 質問48: どちらかが控え無しなら、別のログインとは分からない", async () => {
    const generation = await freshModule();
    expect(generation.isOtherLogin(null, CURRENT)).toBe(false);
    expect(generation.isOtherLogin(CURRENT, null)).toBe(false);
  });

  it("#551 質問48: どちらかが保存先を読めなかった値なら、別のログインとは分からない", async () => {
    const generation = await freshModule();
    const unreadable = captureWhileRefused(generation);
    expect(generation.isOtherLogin(unreadable, CURRENT)).toBe(false);
    expect(generation.isOtherLogin(CURRENT, unreadable)).toBe(false);
  });

  it("#551 対照: 両方が読めて違えば別のログイン、同じなら別のログインではない", async () => {
    const generation = await freshModule();
    expect(generation.isOtherLogin(OTHER, CURRENT)).toBe(true);
    expect(generation.isOtherLogin(CURRENT, CURRENT)).toBe(false);
  });
});

describe("#551 下書きを書く前の確かめ（このタブでまだログインしていない）", () => {
  it("#551 対照: 開いたばかりのタブ（前の世代を消せなかったログインが無い）では、下書きを書く前の確かめは、ほかのタブが書いた世代を変えない", async () => {
    window.localStorage.setItem(GENERATION_KEY, CURRENT);
    const generation = await freshModule();
    generation.renewLoginGenerationIfPending();
    expect(window.localStorage.getItem(GENERATION_KEY)).toBe(CURRENT);
    expect(generation.matchLoginGeneration(CURRENT)).toBe("same");
  });
});
