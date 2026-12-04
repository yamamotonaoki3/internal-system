import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  continueEditing,
  leaveDialogName,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { ClientForm } from "./ClientForm";

it("#245 AC-1・AC-2 T-22: 取引先名を変えて移ると確認し、欄のキャンセルでは確認しない", async () => {
  const onCancel = vi.fn();
  const { user } = renderLeaveGuard(
    <ClientForm mode="create" onSave={vi.fn()} onCancel={onCancel} />,
  );
  await user.type(
    screen.getByRole("textbox", { name: "取引先名" }),
    "[[E2E_TEST]取引先",
  );
  await user.click(leaveLink());
  await user.click(await continueEditing());
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
});
