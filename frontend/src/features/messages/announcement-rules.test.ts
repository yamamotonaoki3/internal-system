import { expect, it, vi } from "vitest";

async function readRules() {
  // モジュール初期化時の検証規則も、テスト中に評価する。
  vi.resetModules();
  return import("../../../../shared/announcement-rules");
}

function messages(result: {
  success: boolean;
  error?: { issues: { message: string }[] };
}) {
  return result.error?.issues.map(({ message }) => message);
}

it("#482 7-2 AC-7: 申請と直接削除の理由を前後の空白を除いて検証する", async () => {
  const { announcementDeleteReasonSchema, emergencyDeletionBodySchema } =
    await readRules();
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

it("#482 7-2 AC-7: 申請の状態と理由の境界を保つ", async () => {
  const {
    announcementDeleteReasonSchema,
    emergencyDeletionBodySchema,
    EMERGENCY_DELETION_STATUSES,
  } = await readRules();
  expect(EMERGENCY_DELETION_STATUSES).toEqual([
    "pending",
    "approved",
    "rejected",
    "cancelled",
    "void",
  ]);
  const reason = "字".repeat(500);
  expect(emergencyDeletionBodySchema.parse({ reason: ` ${reason} ` })).toEqual({
    reason,
  });
  expect(announcementDeleteReasonSchema.parse(reason)).toBe(reason);
  expect(
    messages(announcementDeleteReasonSchema.safeParse("削除\0理由")),
  ).toEqual(["理由に使用できない文字があります"]);
  expect(emergencyDeletionBodySchema.safeParse({ reason: 482 }).success).toBe(
    false,
  );
});

it("#482 7-2 AC-7: 必須の申請と任意の依頼の理由の契約を保つ", async () => {
  const { changeRequestBodySchema, emergencyDeletionBodySchema, MARK_KINDS } =
    await readRules();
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
