import { expect, it } from "vitest";
import { actionLabel } from "./action-labels";

it("#127 AC-3: 再発行の監査を日本語の操作名で表示する", () => {
  expect(actionLabel("account.password_reissue")).toBe("パスワードの再発行");
});
