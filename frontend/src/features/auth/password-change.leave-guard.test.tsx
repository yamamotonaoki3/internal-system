import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useNavigate } from "react-router";
import { expect, it } from "vitest";
import { SHELL_USER } from "../../test/app-shell-harness";
import {
  continueEditing,
  leaveDialogName,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { server } from "../../test/server";
import { PasswordChangeForm } from "./components/PasswordChangeForm";
import { useSession } from "./hooks/useSession";

function Form() {
  const navigate = useNavigate();
  const session = useSession();
  const next = () => void navigate("/other");
  return (
    session.data && <PasswordChangeForm onSuccess={next} onCancel={next} />
  );
}

it("#245 AC-1・AC-2・AC-3 T-13: パスワードを端末に保存せず、キャンセルを確認し、保存成功で移る", async () => {
  const session = {
    user: SHELL_USER,
    mustChangePassword: false,
    reauthenticatedAt: null,
    permissions: [],
  };
  server.use(
    http.get("/api/auth/session", () => HttpResponse.json(session)),
    http.put("/api/me/password", () => HttpResponse.json(session)),
  );
  const { user, router } = renderLeaveGuard(<Form />);
  const current = "TestOldPassword245!";
  const next = "TestNewPassword245!";
  await user.type(
    await screen.findByLabelText("現在のパスワード", { exact: true }),
    current,
  );
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  await user.click(await continueEditing());
  await user.type(
    screen.getByLabelText("新しいパスワード", { exact: true }),
    next,
  );
  await user.type(
    screen.getByLabelText("新しいパスワード（確認）", { exact: true }),
    next,
  );
  for (const value of [current, next]) {
    expect(JSON.stringify(window.localStorage)).not.toContain(value);
    expect(JSON.stringify(window.sessionStorage)).not.toContain(value);
    expect(router.state.location.search).not.toContain(value);
  }
  await user.click(screen.getByRole("button", { name: "パスワードを変更" }));
  await screen.findByRole("heading", { name: "別の画面です" });
  expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
});
