import { expect, it } from "vitest";
import { ACTION_LABELS } from "./action-labels";

it("#221 AC-2 T-33: 監査一覧で社員情報の変更の操作名を日本語で表示する", () => {
  expect(ACTION_LABELS.get("account.info_change")).toBe("社員情報の変更");
});
