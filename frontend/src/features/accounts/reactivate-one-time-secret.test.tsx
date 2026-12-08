import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import {
  createMemoryRouter,
  Link,
  MemoryRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { holdResponse } from "../../test/leave-guard-harness";
import { firePageHide, firePageShow } from "../../test/page-restore-harness";
import { server } from "../../test/server";
import { authKeys, useReauth } from "../auth";
import * as authApi from "../auth/api/auth-api";
import { LogoutButton } from "../auth/components/LogoutButton";
import { authLoginState } from "../auth/login-transition";
import { ReauthProvider } from "../auth/ReauthProvider";
import { LeaveGuardProvider } from "../leave-guard";
import * as accountApi from "./account-api";
import { AccountsList } from "./AccountsList";
import { accountKeys } from "./query-keys";

const base = "/api/admin/accounts";
const employee = "testuser_469_reactivate";
const department = { id: "test_dept_469", name: "[E2E_TEST]469部署" };
const password = "FAKE_SECRET_FOR_TEST_469_REACTIVATED";
const responseMarker = "testuser_469_response";
const discarded =
  "画面を離れたため、一時パスワードは表示しません。本人へ伝えていない場合は、パスワードを再発行してください";
const busyMessage =
  "再有効化しています。完了するまで、この画面から移動できません";
const uncertain =
  "再有効化できたか確かめられませんでした。一覧で、この社員の状態を確かめてください";
const conflict = "社員の状態が変わりました";
const reactivationSkipped =
  "画面を離れたため、再有効化は行っていません。もう一度操作してください";

const successResponse = () =>
  HttpResponse.json({ id: employee, initialPassword: password });
const conflictResponse = () =>
  HttpResponse.json({ code: "CONFLICT", message: conflict }, { status: 409 });
const malformedResponse = () =>
  HttpResponse.json({ id: responseMarker, unexpectedValue: password });
const malformedError = () =>
  HttpResponse.json(
    {
      code: "VALIDATION_ERROR",
      message: responseMarker,
      fields: { departmentId: password },
    },
    { status: 422 },
  );
const reauthResponse = () =>
  HttpResponse.json({ reauthenticatedAt: new Date().toISOString() });
const dialog = () =>
  screen.getByRole("dialog", { name: "アカウントの再有効化" });
const submit = () =>
  within(dialog()).getByRole("button", { name: "再有効化する" });
const elsewhere = () => screen.getByRole("link", { name: "別の画面" });
const logoutButton = () => screen.getByRole("button", { name: "ログアウト" });

afterEach(() => {
  vi.restoreAllMocks();
});

function RemovableAccounts() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button onClick={() => setShown(false)}>一覧の部品を外す</button>
      {shown && <AccountsList />}
    </>
  );
}

function renderAccounts(
  reactivate: () => Response | Promise<Response> = successResponse,
  requireReauth = false,
) {
  const posted = vi.fn();
  const logout = vi.fn();
  server.use(
    http.get(base, () =>
      HttpResponse.json({
        items: [
          {
            id: employee,
            loginId: employee,
            displayName: employee,
            department: null,
            email: `${employee}@example.com`,
            extension: null,
            jobTitle: null,
            active: false,
            mustChangePassword: false,
            createdAt: "2026-12-08T00:00:00.000Z",
          },
        ],
        nextCursor: null,
      }),
    ),
    http.get(`${base}/department-options`, () =>
      HttpResponse.json({ items: [department] }),
    ),
    http.post(`${base}/${employee}/reactivate`, () => {
      posted();
      return reactivate();
    }),
    http.post("/api/auth/logout", () => {
      logout();
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/auth/reauthenticate", reauthResponse),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(authKeys.session, {
    user: {
      id: "testuser_469_admin",
      loginId: "testuser_469_admin",
      displayName: "testuser_469_admin",
    },
    permissions: ["perm.account.create"],
    mustChangePassword: false,
    reauthenticatedAt: requireReauth ? null : new Date().toISOString(),
  });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const router = createMemoryRouter(
    [
      {
        element: (
          <LeaveGuardProvider>
            <Link to="/other">別の画面</Link>
            <LogoutButton />
            <Outlet />
          </LeaveGuardProvider>
        ),
        children: [
          {
            path: "/accounts",
            element: (
              <ReauthProvider>
                <RemovableAccounts />
              </ReauthProvider>
            ),
          },
          { path: "/login", element: <h1>ログイン（テスト用）</h1> },
          { path: "/other", element: <h1>別の画面です</h1> },
        ],
      },
    ],
    { initialEntries: ["/other", "/accounts"] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  return { client, invalidate, logout, posted, router, user };
}

function renderReauthCall(reauthenticatedAt: string | null = null) {
  const client = new QueryClient();
  client.setQueryData(authKeys.session, { reauthenticatedAt });
  const { result } = renderHook(
    () => ({ ...useReauth(), navigate: useNavigate() }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <button>再認証前の操作</button>
            <ReauthProvider>{children}</ReauthProvider>
          </MemoryRouter>
        </QueryClientProvider>
      ),
    },
  );
  const user = userEvent.setup();
  return { client, result, user };
}

it.each(["呼び出し前", "再認証を省略する送信の直前"])(
  "#469 AC-2 T-R4: %sに中止した操作は送らない",
  async (when) => {
    const { result } = renderReauthCall(
      when === "呼び出し前" ? null : new Date().toISOString(),
    );
    const controller = new AbortController();
    const operation = vi.fn(async () => "完了");
    const success = vi.fn();
    const failure = vi.fn();
    if (when === "呼び出し前") controller.abort();
    act(() => {
      void result.current
        .withReauth("再有効化", operation, controller.signal)
        .then(success, failure);
      controller.abort();
    });
    await waitFor(() =>
      expect(failure).toHaveBeenCalledWith(new Error("再認証を中止しました")),
    );
    expect(operation).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
  },
);

it.each(["文書を離れる", "認証による画面移動", "再認証のキャンセル"])(
  "#469 AC-2 T-R4: %sで再認証待ちを解き、次の試行を受け付ける",
  async (when) => {
    const { result, user } = renderReauthCall();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const operation = vi.fn(async () => "完了");
    const firstFocus = screen.getByRole("button", { name: "再認証前の操作" });
    firstFocus.focus();
    const restoreFocus = vi.spyOn(firstFocus, "focus");
    const failure = vi.fn();
    act(() => {
      void result.current
        .withReauth("再有効化", operation, controller.signal)
        .catch(failure);
    });
    await screen.findByRole("dialog", { name: "再認証" });
    if (when === "文書を離れる") {
      act(() => controller.abort());
      expect(restoreFocus).not.toHaveBeenCalled();
    } else if (when === "認証による画面移動") {
      await act(() => result.current.navigate("/login"));
    } else {
      await user.click(screen.getByRole("button", { name: "キャンセル" }));
      expect(restoreFocus).toHaveBeenCalledOnce();
    }
    await waitFor(() =>
      expect(failure).toHaveBeenCalledWith(new Error("再認証を中止しました")),
    );
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    expect(operation).not.toHaveBeenCalled();
    const nextFailure = vi.fn();
    act(() => {
      void result.current
        .withReauth("再有効化をやり直す", operation)
        .catch(nextFailure);
    });
    await screen.findByRole("heading", {
      name: "再有効化をやり直すの再認証",
    });
    expect(nextFailure).not.toHaveBeenCalled();
  },
);

async function openDialog(
  user: ReturnType<typeof userEvent.setup>,
  chooseDepartment = true,
) {
  const row = await screen.findByRole("row", { name: new RegExp(employee) });
  await user.click(within(row).getByRole("button", { name: /再有効化/ }));
  if (chooseDepartment) await selectDepartment(user);
}

async function selectDepartment(user: ReturnType<typeof userEvent.setup>) {
  await within(dialog()).findByRole("option", { name: department.name });
  await user.selectOptions(
    within(dialog()).getByRole("combobox"),
    department.id,
  );
}

function pauseResponse(response = successResponse) {
  const started = holdResponse();
  const finish = holdResponse();
  return {
    started: started.promise,
    finish: finish.resolve,
    async handler() {
      started.resolve();
      await finish.promise;
      return response();
    },
  };
}

function expectNoStoredPassword(client: QueryClient, location: unknown) {
  const stored = JSON.stringify({
    query: client
      .getQueryCache()
      .getAll()
      .map((query) => ({ key: query.queryKey, state: query.state })),
    mutation: client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
    local: { ...window.localStorage },
    session: { ...window.sessionStorage },
    href: window.location.href,
    history: window.history.state,
    location,
  });
  expect(stored).not.toContain(password);
}

it("#469 AC-2 T-R1: pagehide の処理内で一時パスワードを消し、案内を残す", async () => {
  const { client, router, user } = renderAccounts();
  await openDialog(user);
  await user.click(submit());
  await within(dialog()).findByText(password);
  expect(
    within(dialog()).getByText("一時パスワード", { exact: true }),
  ).toBeTruthy();
  expect(within(dialog()).queryByText(discarded)).toBeNull();
  expectNoStoredPassword(client, router.state.location);

  const observe = vi.fn(() => document.body.textContent?.includes(password));
  window.addEventListener("pagehide", observe, { once: true });
  firePageHide();
  expect(observe).toHaveReturnedWith(false);
  expect(
    within(dialog()).getByRole("heading", { name: "アカウントの再有効化" }),
  ).toBeTruthy();
  expect(within(dialog()).getByText(employee)).toBeTruthy();
  expect(
    within(dialog()).queryByText("一時パスワード", { exact: true }),
  ).toBeNull();
  expect(within(dialog()).getByText(discarded)).toBeTruthy();
  expect(within(dialog()).getByRole("button", { name: "閉じる" })).toBeTruthy();
  expectNoStoredPassword(client, router.state.location);
});

it("#469 AC-2 T-R2: タブの切り替えで一時パスワードを消さない", async () => {
  const { user } = renderAccounts();
  await openDialog(user);
  await user.click(submit());
  await within(dialog()).findByText(password);
  const visibility = vi.spyOn(document, "visibilityState", "get");
  for (const state of ["hidden", "visible"] as const) {
    visibility.mockReturnValue(state);
    fireEvent(document, new Event("visibilitychange"));
    expect(within(dialog()).getByText(password)).toBeTruthy();
  }
});

it("#469 AC-2 T-R3: 応答を待つ間に離れたら、値なしで完了を表示し一覧を取り直す", async () => {
  const pending = pauseResponse();
  const { invalidate, user } = renderAccounts(pending.handler);
  await openDialog(user);
  await user.click(submit());
  await pending.started;
  try {
    firePageHide();
    firePageShow();
    expect(within(dialog()).getByText(busyMessage)).toBeTruthy();
    expect(screen.queryByText(reactivationSkipped)).toBeNull();
  } finally {
    pending.finish();
  }
  expect(await within(dialog()).findByText(discarded)).toBeTruthy();
  expect(within(dialog()).getByText(employee)).toBeTruthy();
  expect(screen.queryByText(password)).toBeNull();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: accountKeys.all });
});

it("#469 AC-2 レビュー2・2: 再認証の成功後に一度だけ送信し、応答待ちの離脱では値なしで完了する", async () => {
  const reauth = pauseResponse(reauthResponse);
  const request = pauseResponse();
  const { invalidate, posted, user } = renderAccounts(request.handler, true);
  server.use(http.post("/api/auth/reauthenticate", reauth.handler));
  await openDialog(user);
  await user.click(submit());
  const challenge = within(
    await screen.findByRole("dialog", { name: "再認証" }),
  );
  expect(posted).not.toHaveBeenCalled();
  await user.type(
    challenge.getByLabelText("パスワード"),
    "FAKE_SECRET_FOR_TEST_469_REAUTH",
  );
  await user.click(challenge.getByRole("button", { name: "再認証" }));
  await reauth.started;
  try {
    expect(posted).not.toHaveBeenCalled();
  } finally {
    reauth.finish();
  }
  await request.started;
  try {
    expect(posted).toHaveBeenCalledOnce();
    firePageHide();
    firePageShow();
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    expect(within(dialog()).getByText(busyMessage)).toBeTruthy();
    expect(screen.queryByText(reactivationSkipped)).toBeNull();
  } finally {
    request.finish();
  }
  expect(await within(dialog()).findByText(discarded)).toBeTruthy();
  expect(within(dialog()).getByText(employee)).toBeTruthy();
  expect(screen.queryByText(password)).toBeNull();
  expect(screen.queryByText(reactivationSkipped)).toBeNull();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: accountKeys.all });
  expect(posted).toHaveBeenCalledOnce();
});

it("#469 AC-6 レビュー2・3: 送信直前の確認だけで見送ったときも待機を解除する", async () => {
  const { posted, user } = renderAccounts();
  await openDialog(user);
  const form = submit().closest("form");
  if (form === null) throw new Error("再有効化のフォームが見つかりません");

  // 文書の状態を記録する見張りだけに pagehide を届け、送信直前の確認で見送る経路を確かめる。
  const stop = (event: Event) => event.stopImmediatePropagation();
  window.addEventListener("pagehide", stop, { once: true });
  try {
    act(() => {
      fireEvent.submit(form);
      firePageHide();
      firePageShow();
    });
    await waitFor(() => expect(submit().hasAttribute("disabled")).toBe(false));
    expect(posted).not.toHaveBeenCalled();
    expect(screen.queryByText(password)).toBeNull();
  } finally {
    window.removeEventListener("pagehide", stop);
  }
});

it("#469 AC-2 T-R4: 再認証の待機中に離れたら復元直後に再操作を案内する", async () => {
  const { posted, user } = renderAccounts(successResponse, true);
  await openDialog(user);
  await user.click(submit());
  await screen.findByRole("dialog", { name: "再認証" });
  firePageHide();
  firePageShow();

  expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
  expect(within(dialog()).getByText(reactivationSkipped)).toBeTruthy();
  expect(posted).not.toHaveBeenCalled();
  expect(submit().hasAttribute("disabled")).toBe(false);

  await user.click(submit());
  const retry = await screen.findByRole("dialog", { name: "再認証" });
  await user.click(within(retry).getByRole("button", { name: "キャンセル" }));
  const canceled = "再認証が完了しなかったため、操作は実行していません";
  expect(await within(dialog()).findByText(canceled)).toBeTruthy();
  firePageHide();
  firePageShow();
  expect(within(dialog()).getByText(canceled)).toBeTruthy();
  expect(screen.queryByText(reactivationSkipped)).toBeNull();
  expect(posted).not.toHaveBeenCalled();
});

it.each(["文書から離れる", "ダイアログを取り外す"])(
  "#469 AC-2 レビュー1・8: 再認証の応答を待つ間に%sと遅れた認証から送信しない",
  async (reason) => {
    const { client, posted, user } = renderAccounts(successResponse, true);
    const pending = pauseResponse(reauthResponse);
    server.use(http.post("/api/auth/reauthenticate", pending.handler));
    const authenticate = vi.spyOn(authApi, "reauthenticate");
    await openDialog(user);
    await user.click(submit());
    const reauth = within(
      await screen.findByRole("dialog", { name: "再認証" }),
    );
    await user.type(
      reauth.getByLabelText("パスワード"),
      "FAKE_SECRET_FOR_TEST_469_REAUTH",
    );
    await user.click(reauth.getByRole("button", { name: "再認証" }));
    await pending.started;
    try {
      if (reason === "文書から離れる") {
        firePageHide();
        firePageShow();
        expect(within(dialog()).getByText(reactivationSkipped)).toBeTruthy();
        expect(submit().hasAttribute("disabled")).toBe(false);
      } else {
        fireEvent.click(
          screen.getByRole("button", { name: "一覧の部品を外す" }),
        );
        expect(screen.queryByText(reactivationSkipped)).toBeNull();
      }
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    } finally {
      await act(async () => {
        pending.finish();
        await authenticate.mock.results[0]?.value;
      });
    }
    expect(posted).not.toHaveBeenCalled();
    expect(screen.queryByText(password)).toBeNull();
    if (reason === "文書から離れる") {
      expect(within(dialog()).getByText(reactivationSkipped)).toBeTruthy();
    } else {
      expect(screen.queryByText(reactivationSkipped)).toBeNull();
    }
    expect(client.getQueryData(authKeys.session)).toMatchObject({
      reauthenticatedAt: null,
    });
  },
);

it.each([
  { hide: false, escape: false },
  { hide: true, escape: false },
  { hide: true, escape: true },
])(
  "#469 AC-2 T-R5: 閉じた後に一覧に完了を出す（pagehide=$hide、Esc=$escape）",
  async ({ hide, escape }) => {
    const { user } = renderAccounts();
    await openDialog(user);
    await user.click(submit());
    await within(dialog()).findByText(password);
    if (hide) firePageHide();
    if (escape) {
      const cancel = new Event("cancel", { cancelable: true });
      fireEvent(dialog(), cancel);
      expect(cancel.defaultPrevented).toBe(true);
    } else {
      await user.click(
        within(dialog()).getByRole("button", { name: "閉じる" }),
      );
    }
    expect(
      (await screen.findByText("アカウントを再有効化しました")).getAttribute(
        "role",
      ),
    ).toBe("status");
    expect(screen.queryByText(password)).toBeNull();
  },
);

it.each([
  { name: "不正な成功応答", response: malformedResponse },
  { name: "不正なエラー応答", response: malformedError },
  { name: "応答なし", response: () => HttpResponse.error() },
  {
    name: "本文のない応答",
    response: () => new HttpResponse(null, { status: 503 }),
  },
  {
    name: "JSON でない応答",
    response: () =>
      HttpResponse.html(`<p>${responseMarker}</p>`, { status: 502 }),
  },
  {
    name: "コードのない応答",
    response: () =>
      HttpResponse.json({ message: responseMarker }, { status: 500 }),
  },
  {
    name: "メッセージのない応答",
    response: () =>
      HttpResponse.json({ code: "INTERNAL_ERROR" }, { status: 500 }),
  },
])(
  "#469 AC-2 T-R6: $nameは確認先を案内し、描画までは移動を留める",
  async ({ response }) => {
    const pending = pauseResponse(response);
    const { invalidate, router, user } = renderAccounts(pending.handler);
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => {
        expect(screen.queryByText(uncertain)).toBeNull();
        void router.navigate("/other");
      });
    await openDialog(user);
    await user.click(submit());
    await pending.started;
    pending.finish();
    expect(await screen.findByText(uncertain)).toBeTruthy();
    expect(router.state.location.pathname).toBe("/accounts");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: accountKeys.all });
    expect(report).toHaveBeenCalledExactlyOnceWith(
      new Error("アカウントの再有効化の結果を処理できませんでした"),
    );
    const error = report.mock.calls[0]?.[0];
    expect(error).not.toHaveProperty("cause");
    expect(String(error)).not.toContain(responseMarker);
    expect(String(error)).not.toContain(password);
    expect(screen.queryByText(responseMarker)).toBeNull();
    expect(screen.queryByText(password)).toBeNull();
    await user.click(elsewhere());
    expect(
      await screen.findByRole("heading", { name: "別の画面です" }),
    ).toBeTruthy();
  },
);

it.each([
  { response: conflictResponse, expected: conflict },
  {
    response: () =>
      HttpResponse.json(
        { code: "SERVICE_UNAVAILABLE", message: responseMarker },
        { status: 503 },
      ),
    expected: "操作できませんでした。時間をおいて、もう一度お試しください。",
  },
])(
  "#469 AC-2 レビュー2・1: アプリのエラーには既存の案内を表示する %#",
  async ({ response, expected }) => {
    const { invalidate, user } = renderAccounts(response);
    const report = vi.spyOn(globalThis, "reportError");
    await openDialog(user);
    await user.click(submit());
    expect(await within(dialog()).findByText(expected)).toBeTruthy();
    expect(submit().hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText(uncertain)).toBeNull();
    expect(report).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: accountKeys.all });
  },
);

it.each([
  {
    response: successResponse,
    name: "成功",
    invalidates: true,
    reports: false,
  },
  {
    response: conflictResponse,
    name: "409",
    invalidates: false,
    reports: false,
  },
  {
    response: malformedResponse,
    name: "不正な応答",
    invalidates: true,
    reports: true,
  },
  {
    response: () => HttpResponse.error(),
    name: "応答なし",
    invalidates: true,
    reports: false,
  },
])(
  "#469 AC-2・AC-6 T-R7・T-R9: 二重送信を止め、強制移動後の$nameを表示しない",
  async ({ response, invalidates, reports }) => {
    const pending = pauseResponse(response);
    const send = vi.spyOn(accountApi, "reactivateAccount");
    const { client, invalidate, posted, router, user } = renderAccounts(
      pending.handler,
    );
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    await openDialog(user);
    const form = submit().closest("form");
    if (!form) throw new Error("再有効化フォームがありません");
    const first = new Event("submit", { bubbles: true, cancelable: true });
    const second = new Event("submit", { bubbles: true, cancelable: true });
    act(() => {
      form.dispatchEvent(first);
      form.dispatchEvent(second);
    });
    try {
      expect(first.defaultPrevented).toBe(true);
      expect(second.defaultPrevented).toBe(true);
      await pending.started;
      expect(posted).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/再認証が完了しなかった/)).toBeNull();
      await act(() => router.navigate("/login", { state: authLoginState }));
      expect(
        await screen.findByRole("heading", { name: "ログイン（テスト用）" }),
      ).toBeTruthy();
      expect(router.state.location.pathname).toBe("/login");
    } finally {
      await act(async () => {
        pending.finish();
        await Promise.allSettled([send.mock.results[0]?.value]);
      });
    }
    if (invalidates)
      await waitFor(() =>
        expect(invalidate).toHaveBeenCalledWith({ queryKey: accountKeys.all }),
      );
    else expect(invalidate).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(reports ? 1 : 0);
    expect(screen.queryByText(password)).toBeNull();
    expect(screen.queryByText(conflict)).toBeNull();
    expect(screen.queryByText(uncertain)).toBeNull();
    expectNoStoredPassword(client, router.state.location);
  },
);

it("#469 AC-6 T-R8: 変更なしでも送信中はリンク、戻る、ログアウト、beforeunload を留める", async () => {
  const pending = pauseResponse();
  const { logout, posted, router, user } = renderAccounts(pending.handler);
  await openDialog(user, false);
  await user.click(submit());
  expect(
    await within(dialog()).findByText("所属部署を選んでください"),
  ).toBeTruthy();
  expect(submit().hasAttribute("disabled")).toBe(false);
  expect(posted).not.toHaveBeenCalled();
  await selectDepartment(user);
  await user.click(submit());
  await pending.started;
  try {
    expect(within(dialog()).getByRole("status").textContent).toBe(busyMessage);
    expect(submit().hasAttribute("disabled")).toBe(true);
    expect(
      within(dialog())
        .getByRole("button", { name: "キャンセル" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent(dialog(), new Event("cancel", { cancelable: true }));
    expect(dialog()).toBeTruthy();
    fireEvent.click(elsewhere());
    await act(() => router.navigate(-1));
    fireEvent.click(logoutButton());
    const unload = new Event("beforeunload", { cancelable: true });
    fireEvent(window, unload);
    expect(unload.defaultPrevented).toBe(true);
    expect(router.state.location.pathname).toBe("/accounts");
    expect(screen.queryByRole("heading", { name: "別の画面です" })).toBeNull();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(logout).not.toHaveBeenCalled();
  } finally {
    pending.finish();
  }
  expect(await within(dialog()).findByText(password)).toBeTruthy();
});

it.each([
  { response: successResponse, expected: password },
  { response: conflictResponse, expected: conflict },
])(
  "#469 AC-6 T-R10: 結果が表示されてから確認なしで移動できる %#",
  async ({ response, expected }) => {
    const pending = pauseResponse(response);
    const { router, user } = renderAccounts(pending.handler);
    await openDialog(user);
    await user.click(submit());
    await pending.started;
    try {
      fireEvent.click(elsewhere());
      expect(router.state.location.pathname).toBe("/accounts");
    } finally {
      pending.finish();
    }
    expect(await within(dialog()).findByText(expected)).toBeTruthy();
    await user.click(elsewhere());
    expect(
      await screen.findByRole("heading", { name: "別の画面です" }),
    ).toBeTruthy();
    expect(router.state.location.pathname).toBe("/other");
  },
);
