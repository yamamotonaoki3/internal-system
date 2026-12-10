import { describe, expect, it } from "vitest";
import { z } from "zod";
import { isReadDenial, isTransientReadFailure } from "./read-failure";

const error = (status: number, code = "TEST_ERROR") => ({
  status,
  code,
  message: "[UNIT_TEST]読み込み失敗",
});

describe("#505 C-240-2: 読み込み失敗の分類", () => {
  it.each([
    ["401", error(401), false, false],
    ["403", error(403), true, false],
    ["404", error(404), true, false],
    ["利用者の食い違い", error(409, "SESSION_USER_MISMATCH"), false, false],
    ["別の 409", error(409), false, true],
    ["通信の失敗", error(0), false, true],
    ["499", error(499), false, true],
    ["500", error(500), false, true],
    ["599", error(599), false, true],
    ["応答の形の誤り", z.string().safeParse(12).error, false, true],
    ["その他の失敗", new Error("[UNIT_TEST]失敗"), false, true],
  ] as const)("%s を分類する", (_name, cause, denied, transient) => {
    expect(isReadDenial(cause)).toBe(denied);
    expect(isTransientReadFailure(cause)).toBe(transient);
  });
});
