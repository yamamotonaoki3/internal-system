import { describe, expect, it, vi } from "vitest";
import {
  generateAllowedPassword,
  isPasswordAllowed,
  PasswordGenerationExhaustedError,
} from "./password-policy";

const identity = {
  loginId: "testuser_127_target",
  displayName: "Test Fixture",
};
const allowed = "Uy7!Gx8-4mN2qZ6$";

describe("#127 AC-1e: 生成する一時パスワードの規則", () => {
  it.each([
    ["社員ID", "A1!TESTUSER_127_TARGET"],
    ["表示名", "A1!TEST FIXTURE"],
    ["禁止語", "Password123!"],
    ["構成", "この候補は規則に合わない"],
  ])("%sの規則に合わない候補は作り直す", (_rule, rejected) => {
    const generate = vi.fn(() => allowed).mockReturnValueOnce(rejected);
    expect(generateAllowedPassword(identity, { generate }) === allowed).toBe(
      true,
    );
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("社員IDが3文字なら、その文字列を含む候補を許す", () => {
    const candidate = "ABCuZ8#Gx6-f";
    const generate = vi.fn(() => candidate);
    expect(
      generateAllowedPassword({ ...identity, loginId: "abc" }, { generate }) ===
        candidate,
    ).toBe(true);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it.each([3, undefined])("上限 %s 回で専用の例外を投げる", (maxAttempts) => {
    const generate = vi.fn(() => "Password123!");
    const options =
      maxAttempts === undefined ? { generate } : { generate, maxAttempts };
    expect(() => generateAllowedPassword(identity, options)).toThrow(
      PasswordGenerationExhaustedError,
    );
    expect(generate).toHaveBeenCalledTimes(maxAttempts ?? 10);
  });

  it("既定の生成方法で得た値も規則を満たす", () => {
    expect(isPasswordAllowed(generateAllowedPassword(identity), identity)).toBe(
      true,
    );
  });
});
