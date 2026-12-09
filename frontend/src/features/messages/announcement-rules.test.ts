import { expect, it } from "vitest";
import {
  announcementDeleteReasonSchema,
  changeRequestBodySchema,
  emergencyDeletionBodySchema,
  MARK_KINDS,
} from "../../../../shared/announcement-rules";

function messages(result: {
  success: boolean;
  error?: { issues: { message: string }[] };
}) {
  return result.error?.issues.map(({ message }) => message);
}

it("#482 7-2 AC-7: 申請と直接削除の理由を前後の空白を除いて検証する", () => {
  expect(emergencyDeletionBodySchema.parse({ reason: " 理由 " })).toEqual({
    reason: "理由",
  });
  expect(announcementDeleteReasonSchema.parse(" 理由 ")).toBe("理由");
  expect(messages(announcementDeleteReasonSchema.safeParse(" "))).toEqual([
    "削除の理由を入力してください",
  ]);
  expect(
    messages(announcementDeleteReasonSchema.safeParse("字".repeat(501))),
  ).toEqual(["削除の理由は500文字以内で入力してください"]);
  expect(
    messages(emergencyDeletionBodySchema.safeParse({ reason: " " })),
  ).toEqual(["申請の理由を入力してください"]);
  expect(
    messages(
      emergencyDeletionBodySchema.safeParse({ reason: "字".repeat(501) }),
    ),
  ).toEqual(["申請の理由は500文字以内で入力してください"]);
  expect(
    messages(emergencyDeletionBodySchema.safeParse({ reason: "理由\0" })),
  ).toEqual(["理由に使用できない文字があります"]);
});

it("#482 7-2 AC-7: 必須の申請と任意の依頼の理由の契約を保つ", () => {
  expect(MARK_KINDS).toEqual(["edit", "delete", "emergency_deletion"]);
  expect(emergencyDeletionBodySchema.safeParse({}).success).toBe(false);
  expect(
    emergencyDeletionBodySchema.safeParse({ reason: "理由", extra: true })
      .success,
  ).toBe(false);
  expect(changeRequestBodySchema.parse({ kind: "edit", reason: " " })).toEqual({
    kind: "edit",
    reason: null,
  });
  expect(
    changeRequestBodySchema.parse({ kind: "delete", reason: " 理由 " }),
  ).toEqual({ kind: "delete", reason: "理由" });
  expect(
    messages(
      changeRequestBodySchema.safeParse({
        kind: "edit",
        reason: "字".repeat(501),
      }),
    ),
  ).toEqual(["理由は500文字以内で入力してください"]);
  expect(
    messages(
      changeRequestBodySchema.safeParse({ kind: "edit", reason: "理由\0" }),
    ),
  ).toEqual(["理由に使用できない文字があります"]);
});
