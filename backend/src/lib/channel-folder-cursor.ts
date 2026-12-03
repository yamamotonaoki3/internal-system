import { AppError } from "./app-error";
import type { CursorPayload } from "./cursor";
import { isUlid } from "./ulid";

const SORT_ORDER_DIGITS = 10;
const SORT_ORDER_PATTERN = new RegExp(`^\\d{${SORT_ORDER_DIGITS}}$`);

export function createChannelFolderCursor(
  departmentId: string | null,
  row: { id: string; sortOrder: number },
): CursorPayload {
  if (!isUlid(row.id)) throw new Error("フォルダIDが不正です");
  return {
    v: `${departmentId ?? "company"}:${String(row.sortOrder).padStart(SORT_ORDER_DIGITS, "0")}`,
    id: row.id,
  };
}

export function readChannelFolderCursor(
  cursor: CursorPayload,
  departmentId: string | null,
): CursorPayload & { v: number } {
  const prefix = `${departmentId ?? "company"}:`;
  if (
    typeof cursor.v !== "string" ||
    !cursor.v.startsWith(prefix) ||
    !SORT_ORDER_PATTERN.test(cursor.v.slice(prefix.length))
  )
    throw new AppError("VALIDATION_ERROR", "入力内容を確かめてください", {
      fields: ["cursor"],
    });
  return { v: Number(cursor.v.slice(prefix.length)), id: cursor.id };
}
