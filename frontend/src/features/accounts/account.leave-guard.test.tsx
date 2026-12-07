import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import {
  cancelDialog,
  continueEditing,
  discardAndLeave,
  holdResponse,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { respondProfileWorld } from "../../test/profile-handlers";
import { firePageHide } from "../../test/page-restore-harness";
import { server } from "../../test/server";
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

const DEPARTMENT = { id: "dept_464", name: "[E2E_TEST] テスト部" };
const ISSUED = {
  loginId: "testuser_464_guard",
  initialPassword: "TEST_ONLY_464_GUARD!",
};

function holdIssue() {
  const started = holdResponse();
  let respond!: (response: Response) => void;
  const request = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  server.use(
    http.post("/api/admin/accounts", () => {
      started.resolve();
      return request;
    }),
  );
  return {
    started: started.promise,
    succeed: () =>
      respond(
        HttpResponse.json(
          {
            ...ISSUED,
            id: "01JTESTACCT000000000000464",
            displayName: "testuser_464_guard_name",
            departmentId: DEPARTMENT.id,
            mustChangePassword: true,
            createdAt: "2026-12-07T00:00:00.000Z",
          },
          { status: 201 },
        ),
      ),
  };
}

async function submitIssue(user: ReturnType<typeof renderLeaveGuard>["user"]) {
  await user.type(
    screen.getByRole("textbox", { name: "社員ID" }),
    ISSUED.loginId,
  );
  await user.type(
    screen.getByRole("textbox", { name: "本名" }),
    "testuser_464_guard_name",
  );
  await user.type(
    screen.getByRole("textbox", { name: "メールアドレス" }),
    "testuser_464_guard@example.com",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "所属部署" }),
    DEPARTMENT.id,
  );
  await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "登録する" }));
}

it("#464 計画レビュー 重大1: 完了直前に止めた遷移はフォームが外れた後も再開しない", async () => {
  const request = holdIssue();
  function IssueThenComplete() {
    const [registered, setRegistered] = useState(false);
    return registered ? (
      <h1>登録が完了しました</h1>
    ) : (
      <AccountForm
        departments={[DEPARTMENT]}
        onRegistered={() => {
          fireEvent.click(leaveLink());
          setRegistered(true);
        }}
      />
    );
  }
  const { router, user } = renderLeaveGuard(<IssueThenComplete />);
  await submitIssue(user);
  await request.started;
  request.succeed();
  await screen.findByRole("heading", { name: "登録が完了しました" });
  await waitFor(() =>
    expect(
      [...router.state.blockers.values()].every(
        ({ state }) => state === "unblocked",
      ),
    ).toBe(true),
  );
  expect(router.state.location.pathname).toBe("/form");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(leaveLink());
  expect(router.state.location.pathname).toBe("/other");
});

it("#464 計画レビュー 重大2: 文書を離れた試行の結果は、秘密を渡さずに登録の成功を知らせる", async () => {
  const request = holdIssue();
  const onIssued = vi.fn();
  const onRegistered = vi.fn();
  const { user } = renderLeaveGuard(
    <AccountForm
      departments={[DEPARTMENT]}
      onIssued={onIssued}
      onRegistered={onRegistered}
    />,
  );
  await submitIssue(user);
  await request.started;
  firePageHide();
  request.succeed();
  await waitFor(() => expect(onIssued).toHaveBeenCalledTimes(1));
  expect(onRegistered).toHaveBeenCalledExactlyOnceWith({
    loginId: ISSUED.loginId,
    initialPassword: null,
  });
});

it("#464 計画レビュー 重大3: 取り外したフォームの成功は新しいフォームに反映しない", async () => {
  const request = holdIssue();
  const onIssued = vi.fn();
  const onRegistered = vi.fn();
  function ReplaceForm() {
    const [version, setVersion] = useState(1);
    return (
      <>
        <button type="button" onClick={() => setVersion(2)}>
          新しいフォーム
        </button>
        <AccountForm
          key={version}
          departments={[DEPARTMENT]}
          onIssued={onIssued}
          onRegistered={onRegistered}
        />
      </>
    );
  }
  const { user } = renderLeaveGuard(<ReplaceForm />);
  await submitIssue(user);
  await request.started;
  await user.click(screen.getByRole("button", { name: "新しいフォーム" }));
  const input = screen.getByRole("textbox", { name: "社員ID" });
  await user.type(input, "testuser_464_new_form");
  request.succeed();
  await waitFor(() => expect(onIssued).toHaveBeenCalledTimes(1));
  expect(onRegistered).not.toHaveBeenCalled();
  expect(input).toHaveProperty("value", "testuser_464_new_form");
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
