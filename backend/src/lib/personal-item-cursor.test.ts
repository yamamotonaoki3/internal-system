import { expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "./cursor";
import {
  createPersonalItemCursor,
  readPersonalItemCursor,
} from "./personal-item-cursor";
import { testId } from "../../test/role-fixtures";

const id = testId("420ROW");
const folder = testId("420FOLDER");

it("#420 2-8 AC-2: 同じフォルダでカーソルから登録 ID を読める", () => {
  for (const scope of [folder, "none"]) {
    const cursor = createPersonalItemCursor(scope, { id });
    expect(cursor).toEqual({ v: scope, id });
    expect(
      readPersonalItemCursor(decodeCursor(encodeCursor(cursor)), scope),
    ).toBe(id);
  }
});

it("#420 2-8 AC-2: 異なるフォルダや非文字列の境界はカーソルの入力エラー", () => {
  for (const [v, scope] of [
    [folder, "none"],
    ["none", folder],
    [2, folder],
    [testId("420OTHER"), folder],
  ] as const) {
    const cursor = decodeCursor(btoa(JSON.stringify({ v, id })));
    expect(() => readPersonalItemCursor(cursor, scope)).toThrow(
      expect.objectContaining({ code: "VALIDATION_ERROR", fields: ["cursor"] }),
    );
  }
  expect(() => decodeCursor("壊れたカーソル")).toThrow(
    expect.objectContaining({ code: "VALIDATION_ERROR", fields: ["cursor"] }),
  );
});
