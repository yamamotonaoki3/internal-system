import { screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import {
  cancelDialog,
  continueEditing,
  discardAndLeave,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { respondProfileWorld } from "../../test/profile-handlers";
import { ReauthProvider } from "../auth/ReauthProvider";
import { AccountForm } from "./AccountForm";
import { AccountInfoDialog } from "./AccountInfoDialog";

it("#245 AC-1・AC-3 T-12: アカウント登録の入力を端末に保存せず、画面移動の前に確認する", async () => {
  const { user } = renderLeaveGuard(
    <AccountForm departments={[]} onRegistered={vi.fn()} />,
  );
  const name = "testuser_245_name";
  const email = "testuser_245_account@example.com";
  await user.type(screen.getByRole("textbox", { name: "本名" }), name);
  await user.type(
    screen.getByRole("textbox", { name: "メールアドレス" }),
    email,
  );
  await user.click(leaveLink());
  await user.click(await continueEditing());
  for (const storage of [window.localStorage, window.sessionStorage]) {
    expect(JSON.stringify(storage)).not.toContain(name);
    expect(JSON.stringify(storage)).not.toContain(email);
  }
});

function AccountInfo() {
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  return (
    <ReauthProvider>
      {open && (
        <AccountInfoDialog
          account={{
            id: "testuser_245_info",
            loginId: "testuser_245_info",
            displayName: "testuser_245_info",
            department: null,
            email: "testuser_245_info@example.com",
            extension: null,
            jobTitle: null,
            active: true,
            mustChangePassword: false,
            createdAt: "2026-12-05T00:00:00.000Z",
          }}
          onClose={close}
          onDone={close}
        />
      )}
    </ReauthProvider>
  );
}

it("#245 AC-1・AC-3・AC-4 T-16: 社員情報を端末に保存せず、Esc やキャンセルで離れる前に確認する", async () => {
  respondProfileWorld();
  const { user } = renderLeaveGuard(<AccountInfo />);
  const dialog = screen.getByRole("dialog", { name: "社員情報の変更" });
  const changed = "testuser_245_new@example.com";
  const email = within(dialog).getByRole("textbox", { name: "メールアドレス" });
  await user.clear(email);
  await user.type(email, changed);
  cancelDialog(dialog);
  await user.click(await continueEditing());
  expect(document.activeElement).toBe(
    within(dialog).getByRole("textbox", { name: /役職/ }),
  );
  expect(email).toHaveProperty("value", changed);
  expect(JSON.stringify(window.localStorage)).not.toContain(changed);
  expect(JSON.stringify(window.sessionStorage)).not.toContain(changed);
  await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
  await user.click(await discardAndLeave());
  expect(dialog.isConnected).toBe(false);
});
