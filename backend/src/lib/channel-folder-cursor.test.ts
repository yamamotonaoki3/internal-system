import { describe, expect, it } from "vitest";
import { AppError } from "./app-error";
import {
  createChannelFolderCursor,
  readChannelFolderCursor,
} from "./channel-folder-cursor";
import type { CursorPayload } from "./cursor";

const FOLDER = "01J418FXDR0000000000000000";

describe("#418 2-7 AC-2: フォルダのカーソルの契約", () => {
  it("#418 2-7 AC-2: 変異 S070 不正なIDを含む続きのカーソルを生成しない", () => {
    expect(() =>
      createChannelFolderCursor(null, {
        id: "[UNIT_TEST_418]不正なID",
        sortOrder: 1,
      }),
    ).toThrow(Error);
  });

  it("#418 2-7 AC-2: 変異 S072 会社直属のカーソルはcompanyと10桁の並びの値を持つ", () => {
    expect(
      createChannelFolderCursor(null, { id: FOLDER, sortOrder: 21 }),
    ).toEqual({ v: "company:0000000021", id: FOLDER });
  });

  it("#418 2-7 AC-2: 変異 S073 会社直属の続きはcompanyの範囲で読み、部署の範囲では拒む", () => {
    const cursor: CursorPayload = { v: "company:0000000021", id: FOLDER };
    expect(readChannelFolderCursor(cursor, null)).toEqual({
      v: 21,
      id: FOLDER,
    });
    expect(() =>
      readChannelFolderCursor(cursor, "01J418DEPT0000000000000000"),
    ).toThrow(AppError);
  });

  it("#418 2-7 AC-2: 変異 S074 不正なカーソルは422と入力を確かめる案内を返す", () => {
    expect(() =>
      readChannelFolderCursor({ v: "company:abcdefghij", id: FOLDER }, null),
    ).toThrow(
      expect.objectContaining({
        status: 422,
        code: "VALIDATION_ERROR",
        userMessage: "入力内容を確かめてください",
        details: { fields: ["cursor"] },
      }),
    );
  });
});
