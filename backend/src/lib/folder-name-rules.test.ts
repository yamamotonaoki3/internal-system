import { describe, expect, it } from "vitest";
import {
  folderNameKey,
  folderNameSchema,
} from "../../../shared/folder-name-rules";

describe("#418 2-7 AC-9: フォルダの名前の規則", () => {
  it.each(["a", "あ".repeat(50), "😀".repeat(25)])(
    "#418 2-7 AC-9: SH-01 前後の半角・全角の空白を除いた境界の名前は通る（%s）",
    (name) => {
      expect(folderNameSchema.parse(` 　${name}　 `)).toBe(name);
    },
  );
  it.each(["", " \t　\n ", "あ".repeat(51), "😀".repeat(25) + "a"])(
    "#418 2-7 AC-9: SH-01 空・空白だけ・UTF-16で51文字の名前は拒否する（%s）",
    (name) => {
      expect(folderNameSchema.safeParse(name).success).toBe(false);
    },
  );
  it.each(["\u0000", "\u001f", "\u007f", "\u009f"])(
    "#418 2-7 AC-9: SH-02 名前の中の制御文字を拒否する（%s）",
    (character) => {
      expect(folderNameSchema.safeParse(`test${character}folder`).success).toBe(
        false,
      );
    },
  );
  it("#418 2-7 AC-9: SH-02 名前の中のU+00A0は許可する", () => {
    expect(folderNameSchema.parse("test\u00a0folder")).toBe("test\u00a0folder");
  });
  it("#418 2-7 AC-9: SH-03 比較キーは空白を除いて小文字にする", () => {
    expect(folderNameKey("　 TeSt Folder　 ")).toBe("test folder");
    expect(folderNameKey("TEST Folder")).toBe("test folder");
  });
});
