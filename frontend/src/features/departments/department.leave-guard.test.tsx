import { act, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  SALES,
  MEMBER_DEV,
  respondDepartments,
} from "../../test/department-harness";
import {
  continueEditing,
  leaveDialogName,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { ReauthProvider } from "../auth/ReauthProvider";
import { authKeys } from "../auth";
import { TEST_USER } from "../../test/auth-handlers";
import { DepartmentCreateForm } from "./DepartmentCreateForm";
import { DepartmentRenameForm } from "./DepartmentRenameForm";

it("#245 AC-1・AC-2 T-11: 部署の作成ではオーナーだけを変えても確認する", async () => {
  respondDepartments();
  const { client, user } = renderLeaveGuard(
    <ReauthProvider>
      <DepartmentCreateForm />
    </ReauthProvider>,
  );
  act(() => {
    client.setQueryData(authKeys.session, { user: TEST_USER });
  });
  const select = screen.getByRole("combobox", { name: "オーナー" });
  await screen.findByRole("option", {
    name: `${MEMBER_DEV.displayName}（${MEMBER_DEV.loginId}）`,
  });
  await user.selectOptions(select, MEMBER_DEV.id);
  await user.click(leaveLink());
  await user.click(await continueEditing());
  await user.selectOptions(select, "");
  await user.click(leaveLink());
  await screen.findByRole("heading", { name: "別の画面です" });
});

it("#245 AC-1・AC-2 T-22: 部署名を変えて移ると確認し、欄のキャンセルでは確認しない", async () => {
  const onCancel = vi.fn();
  const { user } = renderLeaveGuard(
    <DepartmentRenameForm
      department={SALES}
      onSave={vi.fn()}
      onCancel={onCancel}
    />,
  );
  const name = screen.getByRole("textbox", { name: "部署名" });
  await user.type(name, "変更");
  await user.click(leaveLink());
  await user.click(await continueEditing());
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
});
