import { z } from "zod";

// V-48。直接削除の理由は、前後の空白を除いて1〜500文字。
export const ANNOUNCEMENT_DELETE_REASON_MAX = 500;
export const ANNOUNCEMENT_DELETE_REASON_REQUIRED =
  "削除の理由を入力してください";
export const ANNOUNCEMENT_DELETE_REASON_TOO_LONG = `削除の理由は${ANNOUNCEMENT_DELETE_REASON_MAX}文字以内で入力してください`;

export const announcementDeleteReasonSchema = z
  .string()
  .trim()
  .min(1, ANNOUNCEMENT_DELETE_REASON_REQUIRED)
  .max(ANNOUNCEMENT_DELETE_REASON_MAX, ANNOUNCEMENT_DELETE_REASON_TOO_LONG)
  // SQLite の length() は NUL より前だけを数える。
  .refine(
    (reason) => !reason.includes("\0"),
    "理由に使用できない文字があります",
  );
