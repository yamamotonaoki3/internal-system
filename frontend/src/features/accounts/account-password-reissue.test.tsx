import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdResponse } from "../../test/leave-guard-harness";
import { firePageHide, firePageShow } from "../../test/page-restore-harness";
import { server } from "../../test/server";
import { authKeys } from "../auth";
import * as authApi from "../auth/api/auth-api";
import { LogoutButton } from "../auth/components/LogoutButton";
import { authLoginState } from "../auth/login-transition";
import { ReauthProvider } from "../auth/ReauthProvider";
import { LeaveGuardProvider } from "../leave-guard";
import { reissueAccountPassword } from "./account-api";
import { AccountsList } from "./AccountsList";
import { accountKeys } from "./query-keys";

const base = "/api/admin/accounts";
const loginId = "testuser_127_component_target";
const targetId = "01JTE2E1270000000000000A02";
const otherId = "01JTE2E1270000000000000A03";
const admin = "testuser_127_component_admin";
const inactive = "testuser_127_component_inactive";
const fixtureSecret = "FAKE_SECRET_FOR_TEST_127_REISSUE";
const completed = "パスワードを再発行しました";
const inProgress = "再発行しています。完了するまで、この画面から移動できません";
const unsent =
  "画面を離れたため、再発行は行っていません。もう一度操作してください";
const uncertain =
  "再発行できたか確かめられませんでした。一覧を読み込み直し、本人へ伝える値が無い場合は、もう一度再発行してください";
const department = {
  id: "testuser_127_department",
  name: "[UNIT_TEST]127部署",
};
const accounts = [loginId, admin, inactive].map((name) => ({
  id: name === loginId ? targetId : name,
  loginId: name,
  displayName: `表示名 ${name}`,
  department,
  active: name !== inactive,
  mustChangePassword: false,
  email: `${name}@example.com`,
  extension: null,
  jobTitle: null,
  createdAt: "2026-12-08T00:00:00.000Z",
}));
const dialog = () => screen.getByRole("dialog", { name: "パスワードの再発行" });
const submit = () =>
  within(dialog()).getByRole("button", { name: "再発行する" });
const row = async (id: string) =>
  within(await screen.findByRole("row", { name: new RegExp(id) }));
const secretIsPresent = () =>
  (document.body.textContent ?? "").includes(fixtureSecret);
const result = () =>
  HttpResponse.json({ id: targetId, initialPassword: fixtureSecret });

function RemountableAccounts() {
  const [version, setVersion] = useState(0);
  return (
    <>
      <button onClick={() => setVersion(version + 1)}>一覧を差し替える</button>
      <AccountsList key={version} />
    </>
  );
}

function setup(
  handler: () => Response | Promise<Response> = result,
  requireReauth = false,
) {
  const posted = vi.fn();
  const logout = vi.fn();
  server.use(
    http.get(base, () =>
      HttpResponse.json({ items: accounts, nextCursor: null }),
    ),
    http.get(`${base}/department-options`, () =>
      HttpResponse.json({ items: [department] }),
    ),
    http.post(`${base}/${targetId}/password-reissue`, () => {
      posted();
      return handler();
    }),
    http.post("/api/auth/reauthenticate", () =>
      HttpResponse.json({ reauthenticatedAt: new Date().toISOString() }),
    ),
    http.post("/api/auth/logout", () => {
      logout();
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(authKeys.session, {
    user: accounts[1],
    permissions: ["perm.account.create", "perm.password.reissue"],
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
                <RemountableAccounts />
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
  const open = async () =>
    user.click(
      (await row(loginId)).getByRole("button", {
        name: `${loginId}のパスワードを再発行`,
      }),
    );
  return { client, invalidate, router, posted, logout, user, open };
}

beforeEach(() => {
  vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

it("#127 AC-1h: 有効な他の社員の行から入力欄なしの確認を開き、取り消せる", async () => {
  const { open, user, posted } = setup();
  for (const id of [admin, inactive]) {
    expect(
      (await row(id)).queryByRole("button", { name: /再発行/ }),
    ).toBeNull();
  }
  const labels = (await row(loginId)).getAllByRole("button", {
    name: /情報を変更|異動|再発行|無効化/,
  });
  expect(labels.map(({ textContent }) => textContent)).toEqual([
    "情報を変更",
    "異動",
    "再発行",
    "無効化",
  ]);
  await open();
  expect(dialog().textContent).toContain(loginId);
  expect(dialog().textContent).toContain(`表示名 ${loginId}`);
  expect(dialog().textContent).toContain(department.name);
  expect(dialog().textContent).toContain(
    "すべてのセッションが無効になり、次のログインでパスワードの変更が必要になります",
  );
  expect(dialog().querySelector("input, textarea, select")).toBeNull();
  await user.click(
    within(dialog()).getByRole("button", { name: "キャンセル" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(completed)).toBeNull();
  expect(posted).not.toHaveBeenCalled();
});

it("#127 AC-1h: 再認証を経た値を一度だけ表示し、閉じると一覧に完了だけを示す", async () => {
  const { client, invalidate, open, posted, router, user } = setup(
    result,
    true,
  );
  await open();
  await user.click(submit());
  const reauth = within(await screen.findByRole("dialog", { name: "再認証" }));
  expect(
    reauth.getByRole("heading", { name: "パスワードの再発行の再認証" }),
  ).toBeTruthy();
  expect(posted).not.toHaveBeenCalled();
  await user.type(
    reauth.getByLabelText("パスワード"),
    "FAKE_SECRET_FOR_TEST_127_REAUTH",
  );
  await user.click(reauth.getByRole("button", { name: "再認証" }));
  await within(dialog()).findByRole("heading", { name: completed });
  expect(posted).toHaveBeenCalledTimes(1);
  expect(within(dialog()).getByText(loginId, { exact: true })).toBeTruthy();
  expect(secretIsPresent()).toBe(true);
  expect(
    within(dialog()).getByRole("button", { name: "初期パスワードをコピー" }),
  ).toBeTruthy();
  expect(within(dialog()).getByText(/クリップボードの履歴や同期/)).toBeTruthy();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: accountKeys.all });
  const stored = JSON.stringify({
    local: { ...localStorage },
    session: { ...sessionStorage },
    url: router.state.location,
    address: window.location.href,
  });
  expect(stored.includes(fixtureSecret)).toBe(false);
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  await user.click(within(dialog()).getByRole("button", { name: "閉じる" }));
  expect(secretIsPresent()).toBe(false);
  expect(screen.getByRole("status").textContent).toBe(completed);
});

it.each(["表示中", "応答待ち"])(
  "#127 AC-1h: %sに文書を離れた場合は完了の案内に値を残さない",
  async (when) => {
    const gate = holdResponse();
    const { open, posted, user } = setup(async () => {
      await gate.promise;
      return result();
    });
    await open();
    await user.click(submit());
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
    if (when === "表示中") {
      gate.resolve();
      await within(dialog()).findByRole("heading", { name: completed });
      expect(secretIsPresent()).toBe(true);
    }
    firePageHide();
    expect(secretIsPresent()).toBe(false);
    if (when === "応答待ち") {
      expect(within(dialog()).getByRole("status").textContent).toBe(inProgress);
      expect(within(dialog()).queryByText(unsent)).toBeNull();
    }
    firePageShow();
    gate.resolve();
    await within(dialog()).findByRole("heading", { name: completed });
    expect(within(dialog()).getByText(loginId, { exact: true })).toBeTruthy();
    expect(
      within(dialog()).getByText(
        /画面を離れたため、この画面では初期パスワードを表示しません/,
      ),
    ).toBeTruthy();
    expect(
      within(dialog()).queryByRole("button", { name: /コピー/ }),
    ).toBeNull();
    expect(secretIsPresent()).toBe(false);
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog(), cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(completed);
  },
);

it.each(["離脱", "キャンセル"])(
  "#127 AC-1h: 再認証中の%sで POST を見送る",
  async (mode) => {
    const { open, posted, user } = setup(result, true);
    await open();
    await user.click(submit());
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    if (mode === "離脱") {
      firePageHide();
      firePageShow();
      expect(await within(dialog()).findByText(unsent)).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    } else {
      await user.click(
        within(reauth).getByRole("button", { name: "キャンセル" }),
      );
      expect(
        await within(dialog()).findByText(/操作は実行していません/),
      ).toBeTruthy();
      firePageHide();
      firePageShow();
      expect(within(dialog()).getByText(/操作は実行していません/)).toBeTruthy();
      expect(within(dialog()).queryByText(unsent)).toBeNull();
    }
    expect(submit().hasAttribute("disabled")).toBe(false);
    expect(posted).not.toHaveBeenCalled();
  },
);

it("#127 AC-1h: 送信直前の確認で文書が離脱済みなら送らず、待機を解除する", async () => {
  const { invalidate, open, posted } = setup();
  await open();
  const form = submit().closest("form");
  if (form === null) throw new Error("確認フォームが見つかりません");
  // 送信直前の条件を単独で確かめるため、再認証の中断を行うリスナーへの通知を止める。
  const stop = (event: Event) => event.stopImmediatePropagation();
  window.addEventListener("pagehide", stop, { once: true });
  try {
    act(() => {
      fireEvent.submit(form);
      firePageHide();
      firePageShow();
    });
    expect(await within(dialog()).findByText(unsent)).toBeTruthy();
    expect(submit().hasAttribute("disabled")).toBe(false);
    expect(posted).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: accountKeys.all });
  } finally {
    window.removeEventListener("pagehide", stop);
  }
});

it.each(["文書を離れる", "ダイアログを取り外す"])(
  "#127 AC-1h: 再認証の応答待ちに%sと、成功が届いても送信しない",
  async (mode) => {
    const { open, posted, user } = setup(result, true);
    const authenticate = vi.spyOn(authApi, "reauthenticate");
    const pending = holdResponse();
    const finish = holdResponse();
    server.use(
      http.post("/api/auth/reauthenticate", async () => {
        pending.resolve();
        await finish.promise;
        return HttpResponse.json({
          reauthenticatedAt: new Date().toISOString(),
        });
      }),
    );
    await open();
    await user.click(submit());
    const reauth = within(
      await screen.findByRole("dialog", { name: "再認証" }),
    );
    await user.type(
      reauth.getByLabelText("パスワード"),
      "FAKE_SECRET_FOR_TEST_127_REAUTH",
    );
    await user.click(reauth.getByRole("button", { name: "再認証" }));
    await pending.promise;
    try {
      if (mode === "文書を離れる") {
        firePageHide();
        firePageShow();
      } else {
        fireEvent.click(
          screen.getByRole("button", { name: "一覧を差し替える" }),
        );
      }
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    } finally {
      await act(async () => {
        finish.resolve();
        await authenticate.mock.results[0]?.value;
      });
    }
    expect(posted).not.toHaveBeenCalled();
    if (mode === "文書を離れる") {
      expect(within(dialog()).getByText(unsent)).toBeTruthy();
      expect(submit().hasAttribute("disabled")).toBe(false);
    }
  },
);

it("#127 AC-1h: 操作者のセッション失効ではダイアログの失敗案内を増やさない", async () => {
  const { open, user } = setup(() =>
    HttpResponse.json(
      { code: "UNAUTHENTICATED", message: "ログインしてください" },
      { status: 401 },
    ),
  );
  await open();
  await user.click(submit());
  await waitFor(() => expect(submit().hasAttribute("disabled")).toBe(false));
  expect(within(dialog()).queryByRole("alert")).toBeNull();
  expect(secretIsPresent()).toBe(false);
  expect(vi.mocked(globalThis.reportError)).not.toHaveBeenCalled();
});

it("#127 AC-1h: 再操作を始めると前の失敗文を消す", async () => {
  const pending = holdResponse();
  const responses = vi
    .fn(async () => {
      await pending.promise;
      return result();
    })
    .mockImplementationOnce(async () =>
      HttpResponse.json(
        { code: "NOT_FOUND", message: "見つかりません" },
        { status: 404 },
      ),
    );
  const { open, posted, user } = setup(responses);
  await open();
  await user.click(submit());
  await within(dialog()).findByRole("alert");
  await user.click(submit());
  try {
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(2));
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    expect(within(dialog()).getByRole("status").textContent).toBe(inProgress);
  } finally {
    pending.resolve();
  }
  await within(dialog()).findByRole("heading", { name: completed });
});

it("#127 AC-1h: 取り外した操作の応答で、開き直した操作の画面を更新しない", async () => {
  const gate = holdResponse();
  const { invalidate, open, posted, user } = setup(async () => {
    await gate.promise;
    return result();
  });
  await open();
  await user.click(submit());
  await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "一覧を差し替える" }));
  await open();
  gate.resolve();
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith({ queryKey: accountKeys.all }),
  );
  expect(submit().hasAttribute("disabled")).toBe(false);
  expect(screen.queryByText(completed)).toBeNull();
  expect(secretIsPresent()).toBe(false);
});

it.each([false, true])(
  "#127 AC-1h: 送信中は二重送信と移動を留め、認証由来の遷移は通す ($0)",
  async (authenticationRedirect) => {
    const gate = holdResponse();
    const { invalidate, logout, open, posted, router, user } = setup(
      async () => {
        await gate.promise;
        return result();
      },
    );
    await open();
    const form = submit().closest("form");
    if (form === null) throw new Error("確認フォームが見つかりません");
    expect(fireEvent.submit(form)).toBe(false);
    expect(fireEvent.submit(form)).toBe(false);
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
    expect(submit().hasAttribute("disabled")).toBe(true);
    expect(within(dialog()).getByRole("status").textContent).toContain(
      "再発行しています。完了するまで、この画面から移動できません",
    );
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog(), cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await user.click(screen.getByRole("button", { name: "ログアウト" }));
    await user.click(screen.getByRole("link", { name: "別の画面" }));
    await act(async () => {
      await router.navigate(-1);
    });
    expect(router.state.location.pathname).toBe("/accounts");
    expect(logout).not.toHaveBeenCalled();
    if (authenticationRedirect) {
      await act(async () => {
        await router.navigate("/login", { state: authLoginState });
      });
      expect(router.state.location.pathname).toBe("/login");
    }
    gate.resolve();
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: accountKeys.all }),
    );
    if (authenticationRedirect) {
      expect(secretIsPresent()).toBe(false);
      expect(screen.queryByText(completed)).toBeNull();
    } else {
      await within(dialog()).findByRole("heading", { name: completed });
      await user.click(screen.getByRole("link", { name: "別の画面" }));
      expect(router.state.location.pathname).toBe("/other");
    }
  },
);

it.each([
  [
    "形式の不正な応答",
    () => HttpResponse.json({ id: targetId, unexpected: fixtureSecret }),
  ],
  [
    "別の社員の ID を返す応答",
    () => HttpResponse.json({ id: otherId, initialPassword: fixtureSecret }),
  ],
  [
    "余分な項目を返す応答",
    () =>
      HttpResponse.json({
        id: targetId,
        initialPassword: fixtureSecret,
        unexpected: true,
      }),
  ],
  [
    "ULID 形式でない ID を返す応答",
    () => HttpResponse.json({ id: loginId, initialPassword: fixtureSecret }),
  ],
  [
    "一時パスワードが空の応答",
    () => HttpResponse.json({ id: targetId, initialPassword: "" }),
  ],
  ["送信した後の通信の失敗", () => HttpResponse.error()],
])(
  "#127 AC-1h: %sは結果不明として再操作を案内する",
  async (_label, response) => {
    const report = vi.mocked(globalThis.reportError);
    const { open, router, user } = setup(response);
    await open();
    await user.click(submit());
    await waitFor(
      () =>
        expect(
          within(dialog())
            .queryByRole("button", { name: "再発行する" })
            ?.hasAttribute("disabled") !== true,
        ).toBe(true),
      { onTimeout: (error) => error },
    );
    expect(within(dialog()).queryByText(uncertain) !== null).toBe(true);
    expect(within(dialog()).queryByText(completed) === null).toBe(true);
    expect(secretIsPresent()).toBe(false);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      new Error("パスワードの再発行の結果を処理できませんでした"),
    );
    expect(report.mock.calls[0]?.[0]).not.toHaveProperty("cause");
    await user.click(screen.getByRole("link", { name: "別の画面" }));
    expect(router.state.location.pathname).toBe("/other");
  },
);

it("#127 AC-1h: 要求と同じ値でも ULID 形式でない ID の成功応答を受け取らない", async () => {
  const path = `${base}/${loginId}/password-reissue`;
  const statuses: number[] = [];
  function recordStatus({
    request,
    response,
  }: {
    request: Request;
    response: Response;
  }) {
    if (request.method === "POST" && new URL(request.url).pathname === path) {
      statuses.push(response.status);
    }
  }

  server.use(
    http.post(path, () =>
      HttpResponse.json({ id: loginId, initialPassword: fixtureSecret }),
    ),
  );
  server.events.on("response:mocked", recordStatus);
  try {
    const rejectedAsInvalid = await reissueAccountPassword(loginId).then(
      () => false,
      (error: unknown) =>
        error instanceof Error &&
        error.message === "パスワード再発行の成功応答が不正です",
    );
    expect(statuses, "モックから届いた HTTP ステータス").toEqual([200]);
    expect(rejectedAsInvalid, "成功応答の形式違反による拒否").toBe(true);
  } finally {
    server.events.removeListener("response:mocked", recordStatus);
  }
});

it("#127 AC-1h: 取り外した操作の不正な応答は、開き直した画面に出さず固定文だけを報告する", async () => {
  const report = vi.mocked(globalThis.reportError);
  const gate = holdResponse();
  const { open, posted, user } = setup(async () => {
    await gate.promise;
    return HttpResponse.json({ id: targetId, unexpected: fixtureSecret });
  });
  await open();
  await user.click(submit());
  await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "一覧を差し替える" }));
  await open();
  gate.resolve();
  await waitFor(() => expect(report.mock.calls.length).toBe(1));
  expect(report).toHaveBeenCalledExactlyOnceWith(
    new Error("パスワードの再発行の結果を処理できませんでした"),
  );
  expect(report.mock.calls[0]?.[0]).not.toHaveProperty("cause");
  expect(within(dialog()).queryByRole("alert")).toBeNull();
  expect(screen.queryByText(completed) === null).toBe(true);
  expect(submit().hasAttribute("disabled")).toBe(false);
  expect(secretIsPresent()).toBe(false);
});

it.each([
  [403, "FORBIDDEN", undefined, "アカウントを管理する権限がありません。"],
  [
    404,
    "NOT_FOUND",
    undefined,
    "対象が見つかりません。一覧を読み込み直してください。",
  ],
  [
    409,
    "CONFLICT",
    "inactive",
    "無効なアカウントのパスワードは再発行できません",
  ],
  [
    409,
    "CONFLICT",
    "target_changed",
    "この社員の情報が、操作の途中で変わりました",
  ],
  [
    422,
    "VALIDATION_ERROR",
    undefined,
    "自分のパスワードは、ここでは再発行できません",
  ],
  [
    503,
    "SERVICE_UNAVAILABLE",
    undefined,
    "操作できませんでした。時間をおいて、もう一度お試しください。",
  ],
] as const)(
  "#127 AC-1h: エラー %s %s %s の案内を表示する",
  async (status, code, reason, message) => {
    const { open, user } = setup(() =>
      HttpResponse.json({ code, reason, message }, { status }),
    );
    await open();
    await user.click(submit());
    expect((await within(dialog()).findByRole("alert")).textContent).toContain(
      message,
    );
    expect(submit().hasAttribute("disabled")).toBe(false);
    expect(secretIsPresent()).toBe(false);
    expect(vi.mocked(globalThis.reportError)).not.toHaveBeenCalled();
  },
);
