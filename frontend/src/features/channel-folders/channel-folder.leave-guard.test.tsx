import { screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  continueEditing,
  leaveDialogName,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { FolderNameDialog } from "./components/FolderNameDialog";

it("#245 AC-1・AC-2 T-17: 共通フォルダの最新の名前を読み込むと、その値が基準になる", async () => {
  const folder = {
    id: "test-folder-245",
    name: "[E2E_TEST]旧名",
    version: 1,
    sortOrder: 1,
  };
  const onClose = vi.fn();
  const { user } = renderLeaveGuard(
    <FolderNameDialog
      folder={folder}
      onSave={async () => {
        throw {
          code: "CONFLICT",
          status: 409,
          message: "最新の内容を確認してください",
        };
      }}
      loadLatest={async () => ({
        ...folder,
        name: "[E2E_TEST]最新名",
        version: 2,
      })}
      onClose={onClose}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: /の名前を変更/ });
  const field = within(dialog).getByRole("textbox", { name: "フォルダ名" });
  const cancel = within(dialog).getByRole("button", { name: "キャンセル" });
  await user.clear(field);
  await user.type(field, "[[E2E_TEST]編集名");
  await user.click(cancel);
  await user.click(await continueEditing());
  await user.click(
    within(dialog).getByRole("button", { name: "保存" }),
  );
  await user.click(
    await within(dialog).findByRole("button", { name: "最新の内容を読み込む" }),
  );
  expect(field).toHaveProperty("value", "[E2E_TEST]最新名");
  await user.click(cancel);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
});
