// #199 AC-1〜AC-4: 画面S-23（アカウント登録。個別のみ）のコンポーネントテスト。API は MSW で返す。
// データはすべて架空（testuser_001・example.com・テスト太郎）。初期パスワードもテスト専用の架空の値。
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
import {
  createMemoryRouter,
  Link,
  MemoryRouter,
  Outlet,
  Route,
  RouterProvider,
  Routes,
} from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { accountKeys } from "../features/accounts/query-keys";
import { LogoutButton } from "../features/auth/components/LogoutButton";
import { LeaveGuardProvider, useLeaveGuard } from "../features/leave-guard";
import {
  continueEditing,
  discardAndLeave,
  holdResponse,
} from "../test/leave-guard-harness";
import { firePageHide, firePageShow } from "../test/page-restore-harness";
import { server } from "../test/server";
import { AccountCreatePage } from "./AccountCreatePage";

const BASE = "/api/admin/accounts";
// 画面にだけ出て、どこにも残ってはいけない値（架空）
const TEST_INITIAL_PASSWORD = "Tq7#xZ9!mK2$pW4v";
const DEPT_A = {
  id: "01JTESTDEPT000000000000001",
  name: "[E2E_TEST]テスト部A",
};
const DEPT_B = {
  id: "01JTESTDEPT000000000000002",
  name: "[E2E_TEST]テスト部B",
};
const VALID = {
  loginId: "testuser_001",
  legalName: "テスト太郎",
  email: "testuser_001@example.com",
};

type Counter = { post: number; lastBody: unknown };

function respondOptions() {
  server.use(
    http.get(`${BASE}/department-options`, () =>
      HttpResponse.json({ items: [DEPT_A, DEPT_B] }),
    ),
  );
}

function respondCreated(counter: Counter) {
  server.use(
    http.post(BASE, async ({ request }) => {
      counter.post += 1;
      counter.lastBody = await request.json();
      return HttpResponse.json(
        {
          id: "01JTESTACCT000000000000001",
          loginId: VALID.loginId,
          displayName: VALID.legalName,
          departmentId: DEPT_A.id,
          mustChangePassword: true,
          createdAt: "2026-11-09T00:00:00.000Z",
          initialPassword: TEST_INITIAL_PASSWORD,
        },
        { status: 201, headers: { "Cache-Control": "no-store" } },
      );
    }),
  );
}

function createClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderPage(client = createClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/accounts/new"]}>
        <Routes>
          <Route path="/accounts/new" element={<AccountCreatePage />} />
          <Route path="/accounts" element={<p>一覧（テスト用）</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, ...view };
}

function cacheDump(client: QueryClient): string {
  const queries = client
    .getQueryCache()
    .getAll()
    .map((query) => ({ key: query.queryKey, state: query.state }));
  const mutations = client
    .getMutationCache()
    .getAll()
    .map((mutation) => ({
      key: mutation.options.mutationKey,
      state: mutation.state,
      variables: mutation.state.variables,
    }));
  return JSON.stringify({ queries, mutations });
}

function storageDump(): string {
  const all: string[] = [];
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i) ?? "";
      all.push(key, storage.getItem(key) ?? "");
    }
  }
  return all.join("\n");
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText(/社員ID/), VALID.loginId);
  await user.type(screen.getByLabelText(/本名/), VALID.legalName);
  await user.type(screen.getByLabelText(/メールアドレス$/), VALID.email);
  await user.selectOptions(
    await screen.findByRole("combobox", { name: /所属部署/ }),
    DEPT_A.id,
  );
  await user.click(screen.getByRole("checkbox", { name: /会社が発行した/ }));
}

const submitButton = () => screen.getByRole("button", { name: "登録する" });
const logoutButton = () => screen.getByRole("button", { name: "ログアウト" });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  respondOptions();
});

const REGISTERED = "登録が完了しました";
const REGISTERING = "登録しています。完了するまで、この画面から移動できません";
const CREATE_PATH = "/accounts/new";
const NEW_EMPLOYEE = {
  loginId: "testuser_464_second",
  legalName: "testuser_464_name",
  email: "testuser_464_second@example.com",
};
const SECOND_PASSWORD = "TEST_ONLY_464_SECOND!";

function DirtySibling() {
  useLeaveGuard({
    isDirty: true,
    onDiscard: () => undefined,
    focus: () => undefined,
  });
  return null;
}

function renderGuardedCreate(
  anotherDirtyForm = false,
  previousEntry: string | { pathname: string; state: unknown } = "/accounts",
) {
  const client = createClient();
  const router = createMemoryRouter(
    [
      {
        element: (
          <LeaveGuardProvider>
            <Link to="/other">別の画面</Link>
            <LogoutButton />
            {anotherDirtyForm && <DirtySibling />}
            <Outlet />
          </LeaveGuardProvider>
        ),
        children: [
          { path: CREATE_PATH, element: <AccountCreatePage /> },
          { path: "/accounts", element: <h1>一覧（テスト用）</h1> },
          { path: "/other", element: <h1>別の画面です</h1> },
          { path: "/login", element: <h1>ログイン（テスト用）</h1> },
        ],
      },
    ],
    { initialEntries: [previousEntry, CREATE_PATH] },
  );
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client, router, user };
}

const cancel = () => screen.getByRole("button", { name: "キャンセル" });
const registerAnother = () =>
  screen.getByRole("button", { name: "続けて登録" });
const goElsewhere = () => screen.getByRole("link", { name: "別の画面" });
const employeeId = () => screen.getByRole("textbox", { name: "社員ID" });

function submitEvent() {
  const form = submitButton().closest("form");
  if (form === null) throw new Error("登録フォームがありません");
  fireEvent.submit(form);
}

function created(
  loginId = VALID.loginId,
  initialPassword = TEST_INITIAL_PASSWORD,
) {
  return HttpResponse.json(
    {
      id: "01JTESTACCT000000000000464",
      loginId,
      displayName: "testuser_464_display",
      departmentId: DEPT_A.id,
      mustChangePassword: true,
      createdAt: "2026-12-07T00:00:00.000Z",
      initialPassword,
    },
    { status: 201 },
  );
}

function pendingCreation() {
  const started = holdResponse();
  let respond!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  return {
    started: started.promise,
    respond,
    handler: () => {
      started.resolve();
      return pending;
    },
  };
}

function holdCreation() {
  const request = pendingCreation();
  server.use(http.post(BASE, request.handler));
  return request;
}

function watchLogout() {
  const logout = vi.fn();
  server.use(
    http.post("/api/auth/logout", () => {
      logout();
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return logout;
}

describe("#464 アカウントの個別発行", () => {
  it("#464 コードレビュー 軽微7: 未入力で送信していなければ、確認なしでログアウトする", async () => {
    const { user, router } = renderGuardedCreate();
    const logout = watchLogout();
    await screen.findByRole("textbox", { name: "社員ID" });
    await user.click(logoutButton());
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["アプリ内遷移", "履歴"])(
    "#464 コードレビュー 重大2: 送信中は利用者が操作したログイン画面への移動（%s）を待たせる",
    async (source) => {
      const { router, user } = renderGuardedCreate(false, {
        pathname: "/login",
        state: { authLoginTransition: true },
      });
      const request = holdCreation();
      await fillValidForm(user);
      await user.click(submitButton());
      await request.started;
      try {
        await act(async () => {
          if (source === "履歴") await router.navigate(-1);
          else await router.navigate("/login");
        });
        expect(router.state.location.pathname).toBe(CREATE_PATH);
        expect(screen.queryByRole("dialog")).toBeNull();
      } finally {
        request.respond(created());
      }
      expect(
        await screen.findByRole("heading", { name: REGISTERED }),
      ).toBeTruthy();
      expect(router.state.location.pathname).toBe(CREATE_PATH);
    },
  );

  it("#464 コードレビュー 重大4・軽微7: 成功の応答の形が不正なら結果の確認を案内し、その後は離脱を確認する", async () => {
    const { router, user } = renderGuardedCreate();
    const request = holdCreation();
    const logout = watchLogout();
    const guidance =
      "登録できたか確かめられませんでした。一覧で確かめてください";
    let atReport: boolean | undefined;
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => {
        atReport = screen.queryByText(guidance) !== null;
        fireEvent.click(goElsewhere());
        fireEvent.click(logoutButton());
      });
    try {
      await fillValidForm(user);
      await user.click(submitButton());
      await request.started;
      request.respond(
        HttpResponse.json(
          { loginId: VALID.loginId, initialPassword: TEST_INITIAL_PASSWORD },
          { status: 201 },
        ),
      );
      expect((await screen.findByRole("alert")).textContent).toBe(guidance);
      expect(atReport).toBe(false);
      expect(report).toHaveBeenCalledTimes(1);
      expect(String(report.mock.calls[0]?.[0])).not.toContain(
        TEST_INITIAL_PASSWORD,
      );
      expect(String(report.mock.calls[0]?.[0])).not.toContain(VALID.loginId);
      expect(screen.queryByText(TEST_INITIAL_PASSWORD)).toBeNull();
      expect(router.state.location.pathname).toBe(CREATE_PATH);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(logout).not.toHaveBeenCalled();
      await user.click(logoutButton());
      expect(await continueEditing()).toBeTruthy();
    } finally {
      report.mockRestore();
    }
  });

  it.each(["空", "入力後に空へ戻した"])(
    "#464 AC-1: %s フォームは確認なしで一覧へ戻る",
    async (kind) => {
      const { router, user } = renderGuardedCreate();
      const id = await screen.findByRole("textbox", { name: "社員ID" });
      if (kind !== "空") {
        await user.type(id, VALID.loginId);
        await user.clear(id);
      }
      await user.click(cancel());
      expect(router.state.location.pathname).toBe("/accounts");
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("#464 AC-1: 入力の破棄を確かめ、編集に戻ると入力とキャンセルのフォーカスを保つ", async () => {
    const { router, user } = renderGuardedCreate();
    await fillValidForm(user);
    await user.click(cancel());
    await user.click(await continueEditing());
    expect(employeeId()).toHaveProperty("value", VALID.loginId);
    expect(document.activeElement).toBe(cancel());
    await user.click(cancel());
    await user.click(await discardAndLeave());
    expect(router.state.location).toMatchObject({
      pathname: "/accounts",
      search: "",
      hash: "",
      state: null,
    });
    for (const value of Object.values(VALID))
      expect(storageDump()).not.toContain(value);
  });

  it("#464 AC-2: 必須の6欄を表示し、任意の2欄と読み上げの名前を保つ", async () => {
    renderPage();
    await screen.findByRole("textbox", { name: "社員ID" });
    const required = [
      ...["社員ID", "本名", "表示名", "メールアドレス"].map((name) =>
        screen.getByRole("textbox", { name }),
      ),
      screen.getByRole("combobox", { name: "所属部署" }),
      screen.getByRole("checkbox", {
        name: "会社が発行したメールアドレスだと確認しました",
      }),
    ];
    for (const field of required)
      expect(field.getAttribute("aria-required")).toBe("true");
    for (const name of ["内線番号（任意）", "役職（任意）"])
      expect(
        screen.getByRole("textbox", { name }).hasAttribute("aria-required"),
      ).toBe(false);
    const marks = screen.getAllByText("必須", { exact: true });
    expect(marks).toHaveLength(6);
    for (const mark of marks)
      expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText(/「必須」の項目は入力してください/)).toBeTruthy();
  });

  it.each([
    ["loginId", "社員ID"],
    ["email", "メールアドレス"],
  ])(
    "#464 AC-3: %s の重複を該当欄に出してフォーカスを移し、訂正後に登録できる",
    async (field, label) => {
      let posts = 0;
      const errorMessage = `${label}は既に使われています`;
      server.use(
        http.post(BASE, () => {
          posts += 1;
          return posts === 1
            ? HttpResponse.json(
                {
                  code: "CONFLICT",
                  message: errorMessage,
                  fields: ["unknown", field],
                },
                { status: 409 },
              )
            : created();
        }),
      );
      const user = userEvent.setup();
      renderPage();
      await fillValidForm(user);
      await user.click(submitButton());
      const input = screen.getByRole("textbox", { name: label });
      const error = await screen.findByText(/既に使われています/);
      expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(
        error.id,
      );
      expect(document.activeElement).toBe(input);
      expect(screen.queryByRole("alert")).toBeNull();
      await user.clear(input);
      await user.type(
        input,
        field === "loginId" ? NEW_EMPLOYEE.loginId : NEW_EMPLOYEE.email,
      );
      await user.click(submitButton());
      expect(
        await screen.findByRole("heading", { name: REGISTERED }),
      ).toBeTruthy();
      expect(posts).toBe(2);
    },
  );

  it.each(["CONFLICT", "SESSION_USER_MISMATCH"])(
    "#464 AC-3: %s で欄を特定できない応答は全体に案内する",
    async (code) => {
      server.use(
        http.post(BASE, () =>
          HttpResponse.json(
            {
              code,
              message: "テスト用の重複",
              fields: [code === "CONFLICT" ? "departmentId" : "loginId"],
            },
            { status: 409 },
          ),
        ),
      );
      const user = userEvent.setup();
      renderPage();
      await fillValidForm(user);
      await user.click(submitButton());
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(
        code === "CONFLICT" ? /テスト用の重複.*再送信/ : /登録できませんでした/,
      );
      expect(employeeId().hasAttribute("aria-invalid")).toBe(false);
      expect(
        screen
          .getByRole("combobox", { name: "所属部署" })
          .hasAttribute("aria-invalid"),
      ).toBe(false);
    },
  );

  it("#464 AC-4: 登録の成功時に一覧を無効化し、続けて登録で全欄・秘密・入力値を持ち越さない", async () => {
    const { client, router, user } = renderGuardedCreate();
    const listKey = [...accountKeys.list, { q: "testuser_464" }];
    client.setQueryData(listKey, []);
    client.setQueryData(["unrelated"], []);
    let posts = 0;
    server.use(
      http.post(BASE, () => {
        posts += 1;
        return posts === 1
          ? created()
          : created(NEW_EMPLOYEE.loginId, SECOND_PASSWORD);
      }),
    );
    await fillValidForm(user);
    await user.type(
      screen.getByRole("textbox", { name: "内線番号（任意）" }),
      "01-23",
    );
    await user.type(
      screen.getByRole("textbox", { name: "役職（任意）" }),
      "testuser_464_title",
    );
    await user.click(submitButton());
    await screen.findByRole("heading", { name: REGISTERED });
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(["unrelated"])?.isInvalidated).toBe(false);
    await user.click(registerAnother());
    for (const field of [
      ...screen.getAllByRole("textbox"),
      screen.getByRole("combobox", { name: "所属部署" }),
    ])
      expect(field).toHaveProperty("value", "");
    expect(screen.getByRole("checkbox")).toHaveProperty("checked", false);
    expect(document.activeElement).toBe(employeeId());
    expect(screen.queryByText(TEST_INITIAL_PASSWORD)).toBeNull();
    expect(cacheDump(client)).not.toContain(TEST_INITIAL_PASSWORD);
    expect(client.getMutationCache().getAll()).toHaveLength(0);
    const keys = client
      .getQueryCache()
      .getAll()
      .map(({ queryKey }) => queryKey);
    expect(keys).toHaveLength(3);
    expect(keys).toEqual(
      expect.arrayContaining([
        listKey,
        accountKeys.departmentOptions,
        ["unrelated"],
      ]),
    );
    expect(router.state.location).toMatchObject({
      pathname: CREATE_PATH,
      search: "",
      hash: "",
      state: null,
    });
    for (const value of [...Object.values(VALID), TEST_INITIAL_PASSWORD])
      expect(storageDump()).not.toContain(value);
    await user.type(employeeId(), NEW_EMPLOYEE.loginId);
    await user.type(
      screen.getByRole("textbox", { name: "本名" }),
      NEW_EMPLOYEE.legalName,
    );
    expect(screen.getByRole("textbox", { name: "表示名" })).toHaveProperty(
      "value",
      NEW_EMPLOYEE.legalName,
    );
    await user.type(
      screen.getByRole("textbox", { name: "メールアドレス" }),
      NEW_EMPLOYEE.email,
    );
    await user.selectOptions(screen.getByRole("combobox"), DEPT_A.id);
    await user.click(screen.getByRole("checkbox"));
    await user.click(submitButton());
    expect(await screen.findByText(SECOND_PASSWORD)).toBeTruthy();
    expect(screen.queryByText(TEST_INITIAL_PASSWORD)).toBeNull();
  });

  it("#464 AC-4・AC-5: コピーを待っていても続けて登録を選べ、空のフォームは確認なしで閉じられる", async () => {
    const { router, user } = renderGuardedCreate();
    server.use(http.post(BASE, () => created()));
    const copy = holdResponse();
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async () => {
        await copy.promise;
        throw new Error("書き込みが拒否されました");
      });
    try {
      await fillValidForm(user);
      await user.click(submitButton());
      await user.click(
        await screen.findByRole("button", { name: "初期パスワードをコピー" }),
      );
      await user.click(registerAnother());
      await act(async () => copy.resolve());
      expect(screen.queryByRole("alert")).toBeNull();
      expect(window.getSelection()?.toString()).toBe("");
      await user.click(cancel());
      expect(router.state.location.pathname).toBe("/accounts");
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      write.mockRestore();
    }
  });

  it("#464 AC-4: 一覧への遷移が別の入力欄で止まっても初期パスワードを破棄する", async () => {
    const { router, user } = renderGuardedCreate(true);
    server.use(http.post(BASE, () => created()));
    await fillValidForm(user);
    await user.click(submitButton());
    await screen.findByRole("heading", { name: REGISTERED });
    await user.click(screen.getByRole("button", { name: "一覧へ戻る" }));
    expect(await discardAndLeave()).toBeTruthy();
    expect(router.state.location.pathname).toBe(CREATE_PATH);
    expect(screen.queryByText(TEST_INITIAL_PASSWORD)).toBeNull();
    await user.click(await discardAndLeave());
    expect(router.state.location).toMatchObject({
      pathname: "/accounts",
      search: "",
      hash: "",
      state: { registered: true },
    });
  });
});

describe("#464 計画レビュー 重大1: 送信中と離脱の境目", () => {
  it.each(["空", "入力済み"])(
    "%s フォームの送信イベントの直後から、移動とログアウトを確認なしで止める",
    async (kind) => {
      const { client, router, user } = renderGuardedCreate();
      const request = holdCreation();
      const logout = watchLogout();
      await screen.findByRole("textbox", { name: "社員ID" });
      if (kind === "入力済み") await fillValidForm(user);
      await act(async () => {
        submitEvent();
        fireEvent.click(goElsewhere());
        fireEvent.click(logoutButton());
      });
      try {
        expect(router.state.location.pathname).toBe(CREATE_PATH);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(logout).not.toHaveBeenCalled();
        expect(client.getMutationCache().getAll()).toHaveLength(0);
      } finally {
        request.respond(created());
      }
      if (kind === "空") {
        await screen.findByText("本名を入力してください");
        await user.click(goElsewhere());
        expect(router.state.location.pathname).toBe("/other");
      } else {
        await screen.findByRole("heading", { name: REGISTERED });
      }
    },
  );

  it("送信を待つ間はリンク・戻る・ログアウトを止め、成功後は見出しにフォーカスを移す", async () => {
    const { client, router, user } = renderGuardedCreate();
    const request = holdCreation();
    const logout = watchLogout();
    await fillValidForm(user);
    await user.click(submitButton());
    await request.started;
    const dialogs: boolean[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            (node.matches("dialog") || node.querySelector("dialog") !== null)
          )
            dialogs.push(true);
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      expect(screen.getByRole("status").textContent).toBe(REGISTERING);
      expect(cancel()).toHaveProperty("disabled", true);
      await user.click(goElsewhere());
      await act(async () => {
        await router.navigate(-1);
      });
      await user.click(logoutButton());
      expect(router.state.location.pathname).toBe(CREATE_PATH);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(logout).not.toHaveBeenCalled();
      expect(client.getMutationCache().getAll()).toHaveLength(0);
    } finally {
      request.respond(created());
      observer.disconnect();
    }
    expect(dialogs).toHaveLength(0);
    const heading = await screen.findByRole("heading", { name: REGISTERED });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText(TEST_INITIAL_PASSWORD)).toBeTruthy();
    await user.click(goElsewhere());
    expect(router.state.location.pathname).toBe("/other");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("サーバーのエラーが反映される直前まで待たせ、表示の後には離脱を確認する", async () => {
    const { router, user } = renderGuardedCreate();
    const request = holdCreation();
    await fillValidForm(user);
    await user.click(submitButton());
    await request.started;
    const message = "テスト用の社員IDは既に使われています";
    const beforeCommit = vi.fn(() => {
      expect(screen.queryByText(message, { exact: false })).toBeNull();
      fireEvent.click(goElsewhere());
    });
    employeeId().addEventListener("focus", beforeCommit, { once: true });
    await user.click(goElsewhere());
    expect(screen.queryByRole("dialog")).toBeNull();
    request.respond(
      HttpResponse.json(
        { code: "CONFLICT", message, fields: ["loginId"] },
        { status: 409 },
      ),
    );
    await screen.findByText(message, { exact: false });
    expect(beforeCommit).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe(CREATE_PATH);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(employeeId()).toHaveProperty("value", VALID.loginId);
    await user.click(goElsewhere());
    expect(await continueEditing()).toBeTruthy();
  });

  it("古い入力の検証が失敗しても、今の試行の応答を待つ間に移動しない", async () => {
    const { router, user } = renderGuardedCreate();
    const request = holdCreation();
    await fillValidForm(user);
    await act(async () => {
      fireEvent.change(employeeId(), { target: { value: "" } });
      submitEvent();
      fireEvent.change(employeeId(), { target: { value: VALID.loginId } });
      submitEvent();
    });
    await request.started;
    try {
      await user.click(goElsewhere());
      expect(router.state.location.pathname).toBe(CREATE_PATH);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("status").textContent).toBe(REGISTERING);
    } finally {
      request.respond(created());
    }
    await screen.findByRole("heading", { name: REGISTERED });
  });

  it("古い試行が成功しても今の試行が終わるまで移動せず、古い秘密も表示しない", async () => {
    const { client, router, user } = renderGuardedCreate();
    const earlier = pendingCreation();
    const latest = pendingCreation();
    const listKey = [...accountKeys.list, "testuser_464"];
    client.setQueryData(listKey, []);
    let posts = 0;
    server.use(
      http.post(BASE, () => {
        posts += 1;
        return posts === 1 ? earlier.handler() : latest.handler();
      }),
    );
    await fillValidForm(user);
    submitEvent();
    await waitFor(() => expect(posts).toBe(1));
    submitEvent();
    await waitFor(() => expect(posts).toBe(2));
    earlier.respond(created());
    await waitFor(() =>
      expect(client.getQueryState(listKey)?.isInvalidated).toBe(true),
    );
    try {
      await user.click(goElsewhere());
      expect(router.state.location.pathname).toBe(CREATE_PATH);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(TEST_INITIAL_PASSWORD)).toBeNull();
    } finally {
      latest.respond(created(NEW_EMPLOYEE.loginId, SECOND_PASSWORD));
    }
    expect(await screen.findByText(SECOND_PASSWORD)).toBeTruthy();
  });
});

describe("#464 計画レビュー 重大2: 文書を離れたときの初期パスワード", () => {
  it("入力の検証中に離れた試行は送らず、画面に戻った後は新たに送れる", async () => {
    const { user } = renderGuardedCreate();
    const post = vi.fn();
    server.use(
      http.post(BASE, () => {
        post();
        return created();
      }),
    );
    await fillValidForm(user);
    await act(async () => {
      submitEvent();
      firePageHide();
    });
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByText(REGISTERING)).toBeNull();
    firePageShow();
    await user.click(submitButton());
    expect(
      await screen.findByRole("heading", { name: REGISTERED }),
    ).toBeTruthy();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("応答待ちに離れると秘密のない完了を表示し、一覧は成功時に無効化する", async () => {
    const { client, user } = renderGuardedCreate();
    const request = holdCreation();
    client.setQueryData([...accountKeys.list, "testuser_464"], []);
    await fillValidForm(user);
    await user.click(submitButton());
    await request.started;
    firePageHide();
    firePageShow();
    request.respond(created());
    await screen.findByRole("heading", { name: REGISTERED });
    expect(screen.getByText(VALID.loginId)).toBeTruthy();
    expect(
      screen.getByText(
        /画面を離れたため、この画面では初期パスワードを表示しません/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(TEST_INITIAL_PASSWORD)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "初期パスワードをコピー" }),
    ).toBeNull();
    expect(cacheDump(client)).not.toContain(TEST_INITIAL_PASSWORD);
    expect(
      client.getQueryState([...accountKeys.list, "testuser_464"])
        ?.isInvalidated,
    ).toBe(true);
  });

  it("D-9 のタブ切り替えは表示を保ち、pagehide の処理中に秘密だけを消す", async () => {
    const { user } = renderGuardedCreate();
    server.use(http.post(BASE, () => created()));
    await fillValidForm(user);
    await user.click(submitButton());
    await screen.findByText(TEST_INITIAL_PASSWORD);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    try {
      fireEvent(document, new Event("visibilitychange"));
      expect(screen.getByText(TEST_INITIAL_PASSWORD)).toBeTruthy();
      const stillPresent: boolean[] = [];
      window.addEventListener(
        "pagehide",
        () => {
          stillPresent.push(screen.queryByText(TEST_INITIAL_PASSWORD) !== null);
        },
        { once: true },
      );
      firePageHide();
      expect(stillPresent).toEqual([false]);
      firePageShow();
      fireEvent.focus(window);
      visibility.mockReturnValue("visible");
      fireEvent(document, new Event("visibilitychange"));
      expect(screen.queryByText(TEST_INITIAL_PASSWORD)).toBeNull();
      expect(screen.getByRole("heading", { name: REGISTERED })).toBeTruthy();
      expect(screen.getByText(VALID.loginId)).toBeTruthy();
      expect(screen.getByText(/全体管理者が再発行します/)).toBeTruthy();
      expect(registerAnother()).toBeTruthy();
      expect(screen.getByRole("button", { name: "一覧へ戻る" })).toBeTruthy();
    } finally {
      visibility.mockRestore();
    }
  });
});

it("#464 計画レビュー 重大3: 部署の候補の再取得が失敗しても送信中のフォームを保つ", async () => {
  const { client, user } = renderGuardedCreate();
  const request = holdCreation();
  await fillValidForm(user);
  await user.click(submitButton());
  await request.started;
  server.use(
    http.get(
      `${BASE}/department-options`,
      () => new HttpResponse(null, { status: 503 }),
    ),
  );
  try {
    await act(async () => {
      await client.refetchQueries({ queryKey: accountKeys.departmentOptions });
    });
    expect(client.getQueryState(accountKeys.departmentOptions)?.status).toBe(
      "error",
    );
    expect(employeeId()).toHaveProperty("value", VALID.loginId);
  } finally {
    request.respond(created());
  }
  expect(await screen.findByText(TEST_INITIAL_PASSWORD)).toBeTruthy();
});

it("#464 計画レビュー 重大3: 部署を初回に取得できなければ再試行を案内する", async () => {
  let calls = 0;
  server.use(
    http.get(`${BASE}/department-options`, () => {
      calls += 1;
      return calls === 1
        ? new HttpResponse(null, { status: 503 })
        : HttpResponse.json({ items: [DEPT_A] });
    }),
  );
  const user = userEvent.setup();
  renderPage();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "所属部署の候補を取得できませんでした",
  );
  expect(screen.queryByRole("combobox", { name: "所属部署" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "再試行" }));
  expect(await screen.findByRole("option", { name: DEPT_A.name })).toBeTruthy();
  expect(calls).toBe(2);
});

it("#464 コードレビュー 重大3: 部署の再取得に失敗するとフォームを保ったまま再試行を案内する", async () => {
  const { client, user } = renderGuardedCreate();
  const request = holdCreation();
  await fillValidForm(user);
  await user.click(submitButton());
  await request.started;
  server.use(
    http.get(
      `${BASE}/department-options`,
      () => new HttpResponse(null, { status: 503 }),
    ),
  );
  try {
    await act(async () => {
      await client.refetchQueries({ queryKey: accountKeys.departmentOptions });
    });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "所属部署の候補を取得できませんでした",
    );
    expect(employeeId()).toHaveProperty("value", VALID.loginId);
    expect(screen.getByRole("combobox", { name: "所属部署" })).toHaveProperty(
      "value",
      DEPT_A.id,
    );
    respondOptions();
    await user.click(screen.getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(employeeId()).toHaveProperty("value", VALID.loginId);
  } finally {
    request.respond(created());
  }
  expect(await screen.findByRole("heading", { name: REGISTERED })).toBeTruthy();
});

describe("#199 アカウント登録（S-23）", () => {
  it("#199 AC-1・AC-4: 見出しと、有効な部署の単一選択を出す。CSVの切り替えは置かない", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "アカウント登録" }),
    ).toBeTruthy();
    const select = (await screen.findByRole("combobox", {
      name: /所属部署/,
    })) as unknown as HTMLSelectElement;
    expect(select.multiple).toBe(false);
    await waitFor(() =>
      expect(screen.getByRole("option", { name: DEPT_B.name })).toBeTruthy(),
    );
    expect(screen.queryByText(/CSV/)).toBeNull();
  });

  it("#199 AC-2・AC-3: 正しい入力で送ると、決めた項目だけを送る（emailConfirmed は true、空の任意項目は送らない）", async () => {
    const counter: Counter = { post: 0, lastBody: null };
    respondCreated(counter);
    const user = userEvent.setup();
    renderPage();
    await fillValidForm(user);
    await user.click(submitButton());
    await waitFor(() => expect(counter.post).toBe(1));
    expect(counter.lastBody).toEqual({
      loginId: VALID.loginId,
      legalName: VALID.legalName,
      displayName: VALID.legalName,
      email: VALID.email,
      emailConfirmed: true,
      departmentId: DEPT_A.id,
    });
  });

  it("#199 AC-3（0-1 AC-3）: メールの確認のチェックがないと送らない", async () => {
    const counter: Counter = { post: 0, lastBody: null };
    respondCreated(counter);
    const user = userEvent.setup();
    renderPage();
    await fillValidForm(user);
    await user.click(screen.getByRole("checkbox", { name: /会社が発行した/ }));
    await user.click(submitButton());
    await new Promise((r) => setTimeout(r, 50));
    expect(counter.post).toBe(0);
  });

  it.each([
    ["社員ID 2文字", /社員ID/, "ab"],
    ["社員IDの記号", /社員ID/, "test@user"],
  ])("#199 AC-2: %sは画面でエラーにして送らない", async (_l, label, value) => {
    const counter: Counter = { post: 0, lastBody: null };
    respondCreated(counter);
    const user = userEvent.setup();
    renderPage();
    await fillValidForm(user);
    const field = screen.getByLabelText(label);
    await user.clear(field);
    await user.type(field, value);
    await user.click(submitButton());
    await waitFor(() =>
      expect(field.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(counter.post).toBe(0);
  });

  it("#199 AC-1: 部署を選ばないと送らない", async () => {
    const counter: Counter = { post: 0, lastBody: null };
    respondCreated(counter);
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByLabelText(/社員ID/), VALID.loginId);
    await user.type(screen.getByLabelText(/本名/), VALID.legalName);
    await user.type(screen.getByLabelText(/メールアドレス$/), VALID.email);
    await user.click(screen.getByRole("checkbox", { name: /会社が発行した/ }));
    await user.click(submitButton());
    const select = screen.getByRole("combobox", { name: /所属部署/ });
    await waitFor(() =>
      expect(select.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(counter.post).toBe(0);
  });

  it("#199 AC-2（A-1）: 本名を入れると表示名に同じ値が入り、変えられる", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByLabelText(/本名/), VALID.legalName);
    const display = screen.getByLabelText(/表示名/) as HTMLInputElement;
    expect(display.value).toBe(VALID.legalName);
    await user.clear(display);
    await user.type(display, "テスト表示名");
    expect(display.value).toBe("テスト表示名");
  });

  it("#199 AC-2（A-1）: 本名が30文字なら表示名に同じ値が入り、31文字以上なら表示名の初期値を空にする", async () => {
    const user = userEvent.setup();
    renderPage();
    const legal = await screen.findByLabelText(/本名/);
    const display = screen.getByLabelText(/表示名/) as HTMLInputElement;
    await user.type(legal, "テ".repeat(30));
    expect(display.value).toBe("テ".repeat(30));
    await user.type(legal, "テ");
    expect(display.value).toBe("");
  });

  it("#199 AC-3: 成功すると、社員IDと初期パスワードを一度だけ表示し、フォームを消す", async () => {
    const counter: Counter = { post: 0, lastBody: null };
    respondCreated(counter);
    const user = userEvent.setup();
    renderPage();
    await fillValidForm(user);
    await user.click(submitButton());
    expect(
      await screen.findByRole("heading", { name: "登録が完了しました" }),
    ).toBeTruthy();
    expect(screen.getAllByText(TEST_INITIAL_PASSWORD)).toHaveLength(1);
    expect(screen.getByText(VALID.loginId)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "登録する" })).toBeNull();
    expect(screen.queryByLabelText(/本名/)).toBeNull();
    // 入力欄に入れない
    for (const input of document.querySelectorAll("input"))
      expect(input.value).not.toBe(TEST_INITIAL_PASSWORD);
  });

  it("#199 AC-4（0-1 AC-21）: 入力中も送信後も、localStorage・sessionStorage・URL に入力値と初期パスワードを置かない", async () => {
    const counter: Counter = { post: 0, lastBody: null };
    respondCreated(counter);
    const user = userEvent.setup();
    renderPage();
    await fillValidForm(user);
    for (const value of Object.values(VALID))
      expect(storageDump()).not.toContain(value);
    await user.click(submitButton());
    await screen.findByRole("heading", { name: "登録が完了しました" });
    const dump = storageDump();
    for (const value of [...Object.values(VALID), TEST_INITIAL_PASSWORD])
      expect(dump).not.toContain(value);
    expect(window.location.href).not.toContain(VALID.loginId);
    expect(window.location.href).not.toContain(TEST_INITIAL_PASSWORD);
  });

  it("#199 AC-3・AC-4: 「一覧へ戻る」で S-22 へ移り、初期パスワードはキャッシュにも残らない", async () => {
    const counter: Counter = { post: 0, lastBody: null };
    respondCreated(counter);
    const user = userEvent.setup();
    const { client } = renderPage();
    await fillValidForm(user);
    await user.click(submitButton());
    await screen.findByRole("heading", { name: "登録が完了しました" });
    await user.click(screen.getByRole("button", { name: "一覧へ戻る" }));
    expect(await screen.findByText("一覧（テスト用）")).toBeTruthy();
    expect(screen.queryByText(TEST_INITIAL_PASSWORD)).toBeNull();
    await waitFor(() => {
      const dump = cacheDump(client);
      expect(dump).not.toContain(TEST_INITIAL_PASSWORD);
      expect(dump).not.toContain(VALID.email);
      expect(dump).not.toContain(VALID.legalName);
    });
  });

  it("#199 AC-3・AC-4: 表示中に画面を離れても（アンマウント）、初期パスワードはキャッシュに残らない", async () => {
    const counter: Counter = { post: 0, lastBody: null };
    respondCreated(counter);
    const user = userEvent.setup();
    const { client, unmount } = renderPage();
    await fillValidForm(user);
    await user.click(submitButton());
    await screen.findByRole("heading", { name: "登録が完了しました" });
    unmount();
    await waitFor(() =>
      expect(cacheDump(client)).not.toContain(TEST_INITIAL_PASSWORD),
    );
    expect(storageDump()).not.toContain(TEST_INITIAL_PASSWORD);
  });

  it("#199 AC-2: 409 のときは案内を出し、入力値を残して再送信できる", async () => {
    let posts = 0;
    server.use(
      http.post(BASE, () => {
        posts += 1;
        return HttpResponse.json(
          { code: "CONFLICT", message: "この社員IDは既に使われています" },
          { status: 409 },
        );
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await fillValidForm(user);
    await user.click(submitButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("この社員IDは既に使われています");
    expect((screen.getByLabelText(/社員ID/) as HTMLInputElement).value).toBe(
      VALID.loginId,
    );
    const button = submitButton() as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    await user.click(button);
    await waitFor(() => expect(posts).toBe(2));
  });

  it("#298 AC-5: 409 でも、コードが SESSION_USER_MISMATCH なら、重複の案内にせず、ふつうの失敗の文を出す。入力値は残る", async () => {
    server.use(
      http.post(BASE, () =>
        HttpResponse.json(
          {
            code: "SESSION_USER_MISMATCH",
            message: "[UNIT_TEST_298]別の利用者のセッションです",
          },
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await fillValidForm(user);
    await user.click(submitButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "登録できませんでした。時間をおいて、もう一度お試しください",
    );
    expect(alert.textContent).not.toContain("別の利用者のセッションです");
    expect(alert.textContent).not.toContain("別の値に直して再送信してください");
    expect((screen.getByLabelText(/社員ID/) as HTMLInputElement).value).toBe(
      VALID.loginId,
    );
  });

  it("#199 AC-2: 422 の fields は該当する欄のエラーにする", async () => {
    server.use(
      http.post(BASE, () =>
        HttpResponse.json(
          {
            code: "VALIDATION_ERROR",
            message: "入力内容を確かめてください",
            fields: ["departmentId"],
          },
          { status: 422 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await fillValidForm(user);
    await user.click(submitButton());
    const select = screen.getByRole("combobox", { name: /所属部署/ });
    await waitFor(() =>
      expect(select.getAttribute("aria-invalid")).toBe("true"),
    );
  });
});
