import { screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import {
  cancelDialog,
  continueEditing,
  discardAndLeave,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { PersonalFolderNameDialog } from "./components/PersonalFolderNameDialog";

function Form() {
  const [open, setOpen] = useState(true);
  return (
    open && (
      <PersonalFolderNameDialog
        folder={null}
        onSave={vi.fn()}
        onClose={() => setOpen(false)}
      />
    )
  );
}

it("#245 AC-1・AC-4 T-18: 自分用フォルダの名前を入れたら Esc とキャンセルで確認する", async () => {
  const { user } = renderLeaveGuard(<Form />);
  const dialog = screen.getByRole("dialog", { name: "フォルダを作成" });
  const name = within(dialog).getByRole("textbox", { name: "名前" });
  await user.type(name, "[[E2E_TEST]整理用");
  cancelDialog(dialog);
  await user.click(await continueEditing());
  expect(document.activeElement).toBe(name);
  await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
  await user.click(await discardAndLeave());
  expect(dialog.isConnected).toBe(false);
});
