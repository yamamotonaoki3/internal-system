import { expect, it } from "vitest";
import * as rules from "../../../shared/channel-name-rules";

it("#498 2-6 AC-7（AC-1）: 削除理由は前後の空白を除いて 1〜500 UTF-16 単位", () => {
  const reason = rules.purgeReasonSchema;
  expect(reason.parse("　削除の理由 \t")).toBe("削除の理由");
  expect(reason.safeParse("𠮷".repeat(250)).success).toBe(true);
  for (const invalid of [
    "",
    " 　 ",
    "あ".repeat(501),
    "𠮷".repeat(251),
    3,
    null,
    undefined,
  ]) {
    expect(reason.safeParse(invalid).success).toBe(false);
  }
});
