import { AppError } from "./app-error";
import type { CursorPayload } from "./cursor";
import { isUlid } from "./ulid";

export function createPersonalItemCursor(
  folder: string,
  row: { id: string },
): CursorPayload {
  if (!isUlid(row.id)) throw new Error("登録 ID の形式が不正です");
  return { v: folder, id: row.id };
}

export function readPersonalItemCursor(
  cursor: CursorPayload,
  folder: string,
): string {
  if (cursor.v !== folder)
    throw new AppError("VALIDATION_ERROR", "入力内容を確かめてください", {
      fields: ["cursor"],
    });
  return cursor.id;
}
