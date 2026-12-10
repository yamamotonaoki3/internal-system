import { z } from "zod";

// V-48。直接削除の理由は、前後の空白を除いて1〜500文字。
export const ANNOUNCEMENT_REASON_MAX = 500;
export const ANNOUNCEMENT_DELETE_REASON_MAX = ANNOUNCEMENT_REASON_MAX;
export const ANNOUNCEMENT_DELETE_REASON_REQUIRED =
  "削除の理由を入力してください";
export const ANNOUNCEMENT_DELETE_REASON_TOO_LONG = `削除の理由は${ANNOUNCEMENT_DELETE_REASON_MAX}文字以内で入力してください`;

function requiredAnnouncementReasonSchema(required: string, tooLong: string) {
  return (
    z
      .string()
      .trim()
      .min(1, required)
      .max(ANNOUNCEMENT_REASON_MAX, tooLong)
      // SQLite の length() は NUL より前だけを数える。
      .refine(
        (reason) => !reason.includes("\0"),
        "理由に使用できない文字があります",
      )
  );
}

export const announcementDeleteReasonSchema = requiredAnnouncementReasonSchema(
  ANNOUNCEMENT_DELETE_REASON_REQUIRED,
  ANNOUNCEMENT_DELETE_REASON_TOO_LONG,
);

export const CHANGE_REQUEST_KINDS = ["edit", "delete"] as const;
export type ChangeRequestKind = (typeof CHANGE_REQUEST_KINDS)[number];
export const EMERGENCY_DELETION_MARK = "emergency_deletion";
export const MARK_KINDS = [
  ...CHANGE_REQUEST_KINDS,
  EMERGENCY_DELETION_MARK,
] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

export const EMERGENCY_DELETION_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "cancelled",
  "void",
] as const;
export type EmergencyDeletionStatus =
  (typeof EMERGENCY_DELETION_STATUSES)[number];

export const EMERGENCY_DELETION_SCOPES = ["review", "mine"] as const;
export type EmergencyDeletionScope = (typeof EMERGENCY_DELETION_SCOPES)[number];

export const emergencyDeletionBodySchema = z.strictObject({
  reason: requiredAnnouncementReasonSchema(
    "申請の理由を入力してください",
    `申請の理由は${ANNOUNCEMENT_REASON_MAX}文字以内で入力してください`,
  ),
});

export const changeRequestReasonSchema = z
  .string()
  .trim()
  .max(
    ANNOUNCEMENT_REASON_MAX,
    `理由は${ANNOUNCEMENT_REASON_MAX}文字以内で入力してください`,
  )
  .refine(
    (reason) => !reason.includes("\0"),
    "理由に使用できない文字があります",
  )
  .transform((reason) => (reason === "" ? null : reason));

export const changeRequestBodySchema = z.strictObject({
  kind: z.enum(CHANGE_REQUEST_KINDS),
  reason: changeRequestReasonSchema.optional(),
});
