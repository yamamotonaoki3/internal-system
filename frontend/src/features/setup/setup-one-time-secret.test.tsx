import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ReactElement } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import {
  discardAndLeave,
  holdResponse,
  leaveDialogName,
} from "../../test/leave-guard-harness";
import { firePageHide, firePageShow } from "../../test/page-restore-harness";
import { server } from "../../test/server";
import { LogoutButton } from "../auth/components/LogoutButton";
import { authLoginState } from "../auth/login-transition";
import { LeaveGuardProvider } from "../leave-guard";
import { setupKeys } from "./api/query-keys";
import * as setupApi from "./api/setup-api";
import { SetupFlow } from "./components/SetupFlow";
import { SetupForm } from "./components/SetupForm";
import { useSetupStatus } from "./hooks/useSetupStatus";

const loginId = "testuser_469_setup";
const token = "FAKE_SECRET_FOR_TEST_469_setup_token_aaaaaa";
const password = "FAKE_SECRET_FOR_TEST_469_SETUP_PASSWORD";
const responseMarker = "testuser_469_response";
const completed = "初回セットアップは完了しています。";
const statusError = "状態を確認できませんでした。";
const registering = "登録しています。完了するまで、この画面から移動できません";
const uncertain =
  "登録できたか確かめられませんでした。画面を読み込み直して、初回セットアップの状態を確かめてください";
const success = { user: { loginId }, initialPassword: password };
const submit = () => screen.getByRole("button", { name: "登録する" });
const employee = () => screen.getByLabelText("社員ID", { exact: true });
const elsewhere = () => screen.getByRole("link", { name: "別の画面" });
const confirmation = () =>
  screen.queryByRole("dialog", { name: leaveDialogName });

afterEach(() => {
  vi.restoreAllMocks();
});

function statusResponse(setupRequired: boolean) {
  return HttpResponse.json({ setupRequired });
}

function conflictResponse() {
  return HttpResponse.json(
    { code: "CONFLICT", message: "重複しています" },
    { status: 409 },
  );
}

function deferredResponse() {
  const started = holdResponse();
  let respond!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  return {
    started: started.promise,
    respond,
    handler() {
      started.resolve();
      return response;
    },
  };
}

function ObservedStatus() {
  const status = useSetupStatus();
  return (
    <output data-testid="setup-status">
      {status.isError ? "取得失敗" : String(status.data?.setupRequired)}
    </output>
  );
}

function renderSetup({
  post = () => HttpResponse.json(success),
  element = <SetupFlow />,
}: {
  post?: (request: {
    json: () => Promise<unknown>;
  }) => Response | Promise<Response>;
  element?: ReactElement;
} = {}) {
  const postCalls = vi.fn();
  const logout = vi.fn();
  server.use(
    http.get("/api/setup/status", () => statusResponse(true)),
    http.post("/api/setup", ({ request }) => {
      postCalls();
      return post(request);
    }),
    http.post("/api/auth/logout", () => {
      logout();
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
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
            path: "/setup",
            element: (
              <>
                {element}
                <ObservedStatus />
              </>
            ),
          },
          { path: "/other", element: <h1>別の画面です</h1> },
          { path: "/login", element: <h1>ログイン（テスト用）</h1> },
        ],
      },
    ],
    { initialEntries: ["/login", "/setup"] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client, router, user: userEvent.setup(), postCalls, logout };
}

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByLabelText("セットアップ用のトークン");
  for (const [label, value] of Object.entries({
    セットアップ用のトークン: token,
    会社名: "testuser_469_company",
    部署名: "testuser_469_department",
    社員ID: loginId,
    本名: "testuser_469_name",
    メールアドレス: `${loginId}@example.com`,
  })) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  await user.click(screen.getByRole("checkbox", { name: /会社が発行した/ }));
}

function submitForm() {
  const form = submit().closest("form");
  if (!form) throw new Error("登録フォームがありません");
  fireEvent.submit(form);
}

function expectNoStoredSecret(client: QueryClient, location: unknown) {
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
  expect(stored).not.toContain(token);
}

const statusCases = [
  {
    name: "完了済み",
    response: () => statusResponse(false),
    expected: completed,
  },
  {
    name: "500",
    response: () =>
      HttpResponse.json({ code: "INTERNAL_ERROR" }, { status: 500 }),
    expected: statusError,
  },
];

async function refreshStatus(client: QueryClient, response: () => Response) {
  server.use(http.get("/api/setup/status", response));
  await act(() => client.refetchQueries({ queryKey: setupKeys.status }));
  const status = client.getQueryState<{ setupRequired: boolean }>(
    setupKeys.status,
  );
  await waitFor(() =>
    expect(screen.getByTestId("setup-status").textContent).toBe(
      status?.status === "error"
        ? "取得失敗"
        : String(status?.data?.setupRequired),
    ),
  );
}

it("#469 AC-3 T-S1: pagehide の処理内で初期パスワードを消しログインに案内する", async () => {
  const { client, router, user } = renderSetup();
  await fill(user);
  await user.click(submit());
  await screen.findByText(password);
  expect(client.getQueryData(setupKeys.status)).toEqual({
    setupRequired: false,
  });
  await refreshStatus(client, statusCases[1].response);
  expect(screen.getByText(password)).toBeTruthy();
  expectNoStoredSecret(client, router.state.location);
  const observe = vi.fn(() => document.body.textContent?.includes(password));
  window.addEventListener("pagehide", observe, { once: true });
  firePageHide();
  expect(observe).toHaveReturnedWith(false);
  expect(screen.getByText(completed, { exact: false })).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "ログイン画面" }).getAttribute("href"),
  ).toBe("/login");
  expectNoStoredSecret(client, router.state.location);
});

it("#469 AC-3 T-S2: タブを切り替えても初期パスワードを保つ", async () => {
  const { user } = renderSetup();
  await fill(user);
  await user.click(submit());
  await screen.findByText(password);
  const visibility = vi.spyOn(document, "visibilityState", "get");
  for (const state of ["hidden", "visible"] as const) {
    visibility.mockReturnValue(state);
    fireEvent(document, new Event("visibilitychange"));
    expect(screen.getByText(password)).toBeTruthy();
  }
});

it("#469 AC-3 T-S3: 応答を待つ間に離れたら値なしで完了する", async () => {
  const pending = deferredResponse();
  const { user } = renderSetup({ post: pending.handler });
  await fill(user);
  await user.click(submit());
  await pending.started;
  try {
    firePageHide();
    firePageShow();
  } finally {
    pending.respond(HttpResponse.json(success));
  }
  expect(await screen.findByText(completed, { exact: false })).toBeTruthy();
  expect(screen.queryByText(password)).toBeNull();
});

it.each(statusCases)(
  "#469 AC-5 T-S4: 状態取得が$nameになっても保留中のフォームと入力を保つ",
  async ({ response }) => {
    const pending = deferredResponse();
    const { client, user } = renderSetup({ post: pending.handler });
    await fill(user);
    const input = employee();
    await user.click(submit());
    await pending.started;
    try {
      await refreshStatus(client, response);
      expect(employee()).toBe(input);
      expect(screen.getByDisplayValue(loginId)).toBe(input);
      expect(screen.getByText(registering).getAttribute("role")).toBe("status");
      expect(submit().hasAttribute("disabled")).toBe(true);
    } finally {
      pending.respond(HttpResponse.json(success));
    }
    expect(await screen.findByText(password)).toBeTruthy();
  },
);

it("#469 AC-4 T-S5: 送信中は通常の戻るとリンクでの移動を確認なしで留める", async () => {
  const pending = deferredResponse();
  const { router, user } = renderSetup({ post: pending.handler });
  await fill(user);
  await user.click(submit());
  await pending.started;
  try {
    await act(() => router.navigate(-1));
    await user.click(elsewhere());
    expect(router.state.location.pathname).toBe("/setup");
    expect(
      screen.queryByRole("heading", { name: "ログイン（テスト用）" }),
    ).toBeNull();
    expect(screen.queryByRole("heading", { name: "別の画面です" })).toBeNull();
    expect(confirmation()).toBeNull();
    expect(screen.getByText(registering).getAttribute("role")).toBe("status");
  } finally {
    pending.respond(HttpResponse.json(success));
  }
  expect(await screen.findByText(password)).toBeTruthy();
});

it.each([
  { name: "成功", response: () => HttpResponse.json(success) },
  { name: "応答なし", response: () => HttpResponse.error() },
])(
  "#469 AC-4 T-S6: 認証による移動の後に決着した$nameを破棄する",
  async ({ response }) => {
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const pending = deferredResponse();
    const send = vi.spyOn(setupApi, "submitSetup");
    const { client, router, user } = renderSetup({ post: pending.handler });
    const setQueryData = vi.spyOn(client, "setQueryData");
    await fill(user);
    await user.click(submit());
    await pending.started;
    try {
      await act(() => router.navigate("/login", { state: authLoginState }));
      expect(
        await screen.findByRole("heading", { name: "ログイン（テスト用）" }),
      ).toBeTruthy();
      expect(router.state.location.pathname).toBe("/login");
      expect(confirmation()).toBeNull();
    } finally {
      await act(async () => {
        pending.respond(response());
        await Promise.allSettled([send.mock.results[0]?.value]);
      });
    }
    expect(screen.queryByText(password)).toBeNull();
    expect(screen.queryByText(uncertain)).toBeNull();
    expect(report).not.toHaveBeenCalled();
    expect(setQueryData).not.toHaveBeenCalledWith(setupKeys.status, {
      setupRequired: false,
    });
    expectNoStoredSecret(client, router.state.location);
  },
);

it("#469 AC-4 T-S7: 未入力の送信直後から検証が反映されるまで移動を留める", async () => {
  const { logout, postCalls, router, user } = renderSetup();
  await screen.findByRole("button", { name: "登録する" });
  const unload = new Event("beforeunload", { cancelable: true });
  await act(async () => {
    submitForm();
    fireEvent.click(elsewhere());
    void router.navigate(-1);
    fireEvent.click(screen.getByRole("button", { name: "ログアウト" }));
    fireEvent(window, unload);
  });
  expect(unload.defaultPrevented).toBe(true);
  expect(router.state.location.pathname).toBe("/setup");
  expect(
    screen.queryByRole("heading", { name: "ログイン（テスト用）" }),
  ).toBeNull();
  expect(confirmation()).toBeNull();
  expect(logout).not.toHaveBeenCalled();
  expect(postCalls).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(employee().getAttribute("aria-invalid")).toBe("true"),
  );
  await user.click(elsewhere());
  expect(
    await screen.findByRole("heading", { name: "別の画面です" }),
  ).toBeTruthy();
});

it.each(statusCases)(
  "#469 AC-5 T-S7: 未入力で送らなかった後に状態取得が$nameになればフォームを外す",
  async ({ response, expected }) => {
    const { client, postCalls, user } = renderSetup();
    await user.click(await screen.findByRole("button", { name: "登録する" }));
    await waitFor(() =>
      expect(employee().getAttribute("aria-invalid")).toBe("true"),
    );
    expect(submit().hasAttribute("disabled")).toBe(false);
    await refreshStatus(client, response);
    expect(await screen.findByText(expected, { exact: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "登録する" })).toBeNull();
    expect(postCalls).not.toHaveBeenCalled();
  },
);

it("#469 AC-3・AC-5 T-S7: 検証中に離れて送信を見送った後はフォームの保持を外す", async () => {
  const { client, postCalls, user } = renderSetup();
  await fill(user);
  await act(async () => {
    submitForm();
    firePageHide();
    firePageShow();
  });
  expect(submit().hasAttribute("disabled")).toBe(false);
  await refreshStatus(client, statusCases[0].response);
  expect(await screen.findByText(completed, { exact: false })).toBeTruthy();
  expect(postCalls).not.toHaveBeenCalled();
});

it("#469 AC-4・AC-5 T-S8: POST の応答待ちには次の送信を止め、最初の試行の結果を表示する", async () => {
  const first = deferredResponse();
  const send = vi.spyOn(setupApi, "submitSetup");
  const { postCalls, user } = renderSetup({ post: first.handler });
  await fill(user);
  const form = submit().closest("form");
  if (!form) throw new Error("登録フォームがありません");
  await user.click(submit());
  await first.started;
  try {
    const second = new Event("submit", { bubbles: true, cancelable: true });
    await act(async () => {
      form.dispatchEvent(second);
    });
    expect(second.defaultPrevented).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    first.respond(HttpResponse.json(success));
  }
  expect(await screen.findByText(password)).toBeTruthy();
  expect(postCalls).toHaveBeenCalledTimes(1);
});

it("#469 AC-4・AC-5 レビュー2: 409 の状態取り直し中に次の試行を始めると古い結果を表示しない", async () => {
  const status = deferredResponse();
  const latest = deferredResponse();
  let count = 0;
  const { client, user } = renderSetup({
    post: () => (++count === 1 ? conflictResponse() : latest.handler()),
  });
  await fill(user);
  server.use(http.get("/api/setup/status", status.handler, { once: true }));
  await user.click(submit());
  await status.started;
  try {
    submitForm();
    await latest.started;
    await act(async () => status.respond(statusResponse(true)));
    await waitFor(() =>
      expect(client.getQueryState(setupKeys.status)?.fetchStatus).toBe("idle"),
    );
    expect(submit().hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText(/別の値に直して/)).toBeNull();
    await refreshStatus(client, statusCases[0].response);
    expect(screen.getByDisplayValue(loginId)).toBe(employee());
    expect(screen.getByText(registering).getAttribute("role")).toBe("status");
  } finally {
    status.respond(statusResponse(true));
    latest.respond(HttpResponse.json(success));
  }
  expect(await screen.findByText(password)).toBeTruthy();
  expect(count).toBe(2);
});

it.each([
  {
    response: () =>
      HttpResponse.json({ initialPassword: password, note: responseMarker }),
    status: statusCases[0],
  },
  {
    response: () =>
      HttpResponse.json({ user: { loginId }, note: responseMarker }),
    status: statusCases[1],
  },
  {
    response: () =>
      HttpResponse.json({
        user: { loginId: "" },
        initialPassword: password,
        setupToken: token,
      }),
    status: statusCases[0],
  },
  {
    response: () =>
      HttpResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: responseMarker,
          fields: { loginId: password },
        },
        { status: 422 },
      ),
    status: statusCases[0],
  },
  { response: () => HttpResponse.error(), status: statusCases[1] },
  {
    response: () => new HttpResponse(null, { status: 503 }),
    status: statusCases[0],
  },
  {
    response: () =>
      HttpResponse.html(`<p>${responseMarker}</p>`, { status: 502 }),
    status: statusCases[1],
  },
  {
    response: () =>
      HttpResponse.json({ message: responseMarker }, { status: 500 }),
    status: statusCases[0],
  },
  {
    response: () =>
      HttpResponse.json({ code: "INTERNAL_ERROR" }, { status: 500 }),
    status: statusCases[1],
  },
])(
  "#469 AC-4・AC-5 T-S9: 結果を確認できないときは案内のあるフォームを保つ %#",
  async ({ response, status }) => {
    const pending = deferredResponse();
    const { client, router, user } = renderSetup({ post: pending.handler });
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => {
        expect(screen.queryByText(uncertain)).toBeNull();
        void router.navigate("/other");
      });
    await fill(user);
    await user.click(submit());
    await pending.started;
    try {
      await refreshStatus(client, status.response);
    } finally {
      pending.respond(response());
    }
    expect(await screen.findByText(uncertain)).toBeTruthy();
    expect(screen.getByDisplayValue(loginId)).toBe(employee());
    expect(screen.queryByText(status.expected, { exact: false })).toBeNull();
    expect(screen.queryByText(password)).toBeNull();
    expect(router.state.location.pathname).toBe("/setup");
    expect(confirmation()).toBeNull();
    expect(report).toHaveBeenCalledExactlyOnceWith(
      new Error("初回セットアップの登録結果を処理できませんでした"),
    );
    const error = report.mock.calls[0]?.[0];
    expect(error).not.toHaveProperty("cause");
    for (const value of [responseMarker, token, password])
      expect(String(error)).not.toContain(value);
    expect(screen.queryByText(responseMarker)).toBeNull();
    expectNoStoredSecret(client, router.state.location);
    await user.click(elsewhere());
    await user.click(await discardAndLeave());
    expect(
      await screen.findByRole("heading", { name: "別の画面です" }),
    ).toBeTruthy();
  },
);

it.each([
  {
    response: () =>
      HttpResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: responseMarker,
          fields: ["loginId"],
        },
        { status: 422 },
      ),
    expected: responseMarker,
  },
  {
    response: () =>
      HttpResponse.json(
        { code: "SERVICE_UNAVAILABLE", message: responseMarker },
        { status: 503 },
      ),
    expected:
      "初回セットアップを利用できません。運用者に、セットアップの設定を確かめるよう伝えてください",
  },
])(
  "#469 AC-4 レビュー2・1: アプリのエラーには既存の案内を表示する %#",
  async ({ response, expected }) => {
    const { user } = renderSetup({ post: () => response() });
    const report = vi.spyOn(globalThis, "reportError");
    await fill(user);
    await user.click(submit());
    expect(await screen.findByText(expected)).toBeTruthy();
    expect(submit().hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText(uncertain)).toBeNull();
    expect(report).not.toHaveBeenCalled();
  },
);

it("#469 AC-4 T-S10: ログイン画面へ進むと送信元の履歴を置き換える", async () => {
  const { router, user } = renderSetup();
  await fill(user);
  await user.click(submit());
  await user.click(
    await screen.findByRole("button", { name: "ログイン画面へ進む" }),
  );
  expect(
    await screen.findByRole("heading", { name: "ログイン（テスト用）" }),
  ).toBeTruthy();
  expect(router.state.historyAction).toBe("REPLACE");
  expect(confirmation()).toBeNull();
  expect(screen.queryByText(password)).toBeNull();
  expect(router.state.location.pathname).toBe("/login");
});

it("#469 AC-5 T-S11: 登録済みの 409 は試行終了後に完了済みへ切り替わる", async () => {
  const pending = deferredResponse();
  const { user } = renderSetup({ post: pending.handler });
  await fill(user);
  await user.click(submit());
  await pending.started;
  server.use(http.get("/api/setup/status", () => statusResponse(false)));
  pending.respond(conflictResponse());
  expect(await screen.findByText(completed, { exact: false })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "登録する" })).toBeNull();
});

it("#469 AC-4 T-S12: 保持のコールバックを省略しても失敗の表示と再送信ができる", async () => {
  const onRegistered = vi.fn();
  const onConflict = vi.fn(async () => true);
  let count = 0;
  const { user } = renderSetup({
    post: () =>
      ++count === 1 ? conflictResponse() : HttpResponse.json(success),
    element: <SetupForm onRegistered={onRegistered} onConflict={onConflict} />,
  });
  await fill(user);
  await user.click(submit());
  expect(await screen.findByText(/別の値に直して/)).toBeTruthy();
  expect(onConflict).toHaveBeenCalledTimes(1);
  await user.click(submit());
  await waitFor(() =>
    expect(onRegistered).toHaveBeenCalledExactlyOnceWith({
      loginId,
      initialPassword: password,
    }),
  );
});

it.each([
  { name: "未入力", extension: "", jobTitle: "", sent: {} },
  {
    name: "入力あり",
    extension: "1042",
    jobTitle: "testuser_469_role",
    sent: { extension: "1042", jobTitle: "testuser_469_role" },
  },
])(
  "#469 AC-4: 任意項目が$nameのときの登録内容を保つ",
  async ({ extension, jobTitle, sent }) => {
    const receive = vi.fn();
    const { user } = renderSetup({
      post: async (request) => {
        receive(await request.json());
        return HttpResponse.json(success);
      },
    });
    await fill(user);
    if (extension)
      await user.type(screen.getByLabelText("内線番号（任意）"), extension);
    if (jobTitle)
      await user.type(screen.getByLabelText("役職（任意）"), jobTitle);
    await user.click(submit());
    await screen.findByText(password);
    expect(receive).toHaveBeenCalledExactlyOnceWith({
      setupToken: token,
      companyName: "testuser_469_company",
      departmentName: "testuser_469_department",
      loginId,
      legalName: "testuser_469_name",
      email: `${loginId}@example.com`,
      emailConfirmed: true,
      ...sent,
    });
  },
);

it.each([
  { name: "文字列の例外", reason: responseMarker },
  { name: "空の例外", reason: null },
  {
    name: "コードのない例外",
    reason: { status: 422, message: responseMarker },
  },
  {
    name: "状態のない例外",
    reason: { code: "INTERNAL_ERROR", message: responseMarker },
  },
])(
  "#469 AC-4・AC-5: $nameを受けても結果不明の案内と固定の報告を出す",
  async ({ reason }) => {
    vi.spyOn(setupApi, "submitSetup").mockRejectedValueOnce(reason);
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const { user } = renderSetup();
    await fill(user);
    await user.click(submit());
    expect(await screen.findByText(uncertain)).toBeTruthy();
    expect(report).toHaveBeenCalledExactlyOnceWith(
      new Error("初回セットアップの登録結果を処理できませんでした"),
    );
    expect(report.mock.calls[0]?.[0]).not.toHaveProperty("cause");
    expect(screen.queryByText(responseMarker)).toBeNull();
    expect(submit().hasAttribute("disabled")).toBe(false);
  },
);
