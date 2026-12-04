import { screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  cancelDialog,
  continueEditing,
  discardAndLeave,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { ReauthProvider } from "../auth/ReauthProvider";
import { RejectDialog } from "./components/RejectDialog";

it("#245 AC-1・AC-4 T-21: 退職処理の却下理由を入力すると Esc で確認する", async () => {
  const close = vi.fn();
  const { user } = renderLeaveGuard(
    <ReauthProvider>
      <RejectDialog
        request={{
          id: "test-retirement-request-245",
          status: "pending",
          target: { id: "testuser_001", displayName: "testuser_001" },
          requester: { id: "testuser_002", displayName: "testuser_002" },
          department: { id: "test-dept-245", name: "[E2E_TEST]部署" },
          decisionReason: null,
          createdAt: "2026-12-05T00:00:00.000Z",
          decidedAt: null,
        }}
        onClose={close}
        onDone={vi.fn()}
      />
    </ReauthProvider>,
  );
  const dialog = screen.getByRole("dialog", { name: "退職処理の申請の却下" });
  const reason = within(dialog).getByRole("textbox", { name: "却下の理由" });
  await user.type(reason, "テスト理由");
  cancelDialog(dialog);
  await user.click(await continueEditing());
  expect(document.activeElement).toBe(reason);
  cancelDialog(dialog);
  await user.click(await discardAndLeave());
  expect(close).toHaveBeenCalledTimes(1);
});
