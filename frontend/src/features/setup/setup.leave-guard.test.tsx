import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  continueEditing,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { SetupForm } from "./components/SetupForm";

it("#245 AC-1・AC-3 T-15: セットアップの秘密の値を端末に保存せず、別画面への移動前に確認する", async () => {
  const { user, router } = renderLeaveGuard(
    <SetupForm onRegistered={vi.fn()} onConflict={async () => true} />,
  );
  const value = "test_setup_value_245";
  await user.type(
    screen.getByLabelText("セットアップ用のトークン", { exact: true }),
    value,
  );
  await user.click(leaveLink());
  await user.click(await continueEditing());
  expect(JSON.stringify(window.localStorage)).not.toContain(value);
  expect(JSON.stringify(window.sessionStorage)).not.toContain(value);
  expect(router.state.location.search).not.toContain(value);
});
