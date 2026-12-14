import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Link, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installDomStubs,
  renderApp,
  type DomStubs,
} from "../../test/app-shell-harness";
import { TEST_PASSWORD, TEST_USER } from "../../test/auth-handlers";
import {
  DEV,
  MEMBER_DEV,
  MEMBER_SALES,
  SALES,
  renderDepartments,
  respondDepartments,
  respondReauth,
} from "../../test/department-harness";
import { server } from "../../test/server";
import { authKeys } from "../auth";
import { holdResponse, renderLeaveGuard } from "../../test/leave-guard-harness";
import { ReauthProvider } from "../auth/ReauthProvider";
import {
  DEPARTMENT_CREATED_STATE,
  DepartmentCreateForm,
} from "./DepartmentCreateForm";
import {
  changeDepartmentOwner,
  createDepartment,
  renameDepartment,
} from "./department-api";
import {
  DepartmentAccessDeniedNotice,
  DepartmentsManager,
} from "./DepartmentsManager";
import { OwnerChangeDialog } from "./OwnerChangeDialog";
import { departmentKeys } from "./query-keys";
import { discardDepartmentMutations } from "./useDepartmentMutations";

const base = `/api/admin/departments/${SALES.id}`;
const eligible = {
  id: SALES.id,
  name: SALES.name,
  isActive: true,
  version: 7,
  memberCount: 0,
  ownerHandedOver: true,
  caseCount: 0,
  requestCount: 0,
  canDeactivate: true,
};
const allowed = () => HttpResponse.json(eligible);
function Home() {
  const navigate = useNavigate();
  return (
    <>
      <h1>ホーム</h1>
      <DepartmentAccessDeniedNotice />
      <Link to="/departments">部署管理を開く</Link>
      <button type="button" onClick={() => void navigate(-1)}>
        履歴を戻る
      </button>
    </>
  );
}
const failure = (status: number, code: string, message: string) =>
  HttpResponse.json({ code, message }, { status });

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
});
afterEach(() => {
  stubs.restore();
});

function setup(
  options: {
    recent?: boolean;
    read?: (call: number) => Response | Promise<Response>;
    write?: (body: unknown) => Response;
  } = {},
) {
  let state = SALES;
  respondDepartments([SALES, { ...DEV, isActive: false }], [], {
    list: (items) =>
      HttpResponse.json({
        items: [state, ...items.slice(1)],
        nextCursor: null,
      }),
  });
  let reads = 0;
  const writes: unknown[] = [];
  server.use(
    http.get(
      `${base}/deactivation`,
      () => options.read?.(++reads) ?? allowed(),
    ),
    http.post(`${base}/deactivate`, async ({ request }) => {
      const body = await request.json();
      writes.push(body);
      if (options.write) return options.write(body);
      state = { ...state, isActive: false, version: 8 };
      return HttpResponse.json({
        id: SALES.id,
        isActive: false,
        version: 8,
        updatedAt: new Date().toISOString(),
      });
    }),
  );
  const view = renderDepartments(
    [
      { path: "/departments", element: <DepartmentsManager /> },
      { path: "/", element: <Home /> },
    ],
    {
      at: "/departments",
      reauthenticatedAt:
        options.recent === false ? null : new Date().toISOString(),
    },
  );
  async function open() {
    await view.user.click(
      await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
    );
    return screen.findByRole("dialog", { name: "部署の無効化" });
  }
  return { ...view, open, writes, readCount: () => reads };
}

const confirm = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "無効にする" });
const rows = () => screen.getAllByRole("row");

function conditionsQueries(client: QueryClient) {
  return client.getQueryCache().findAll({
    predicate: (query) => query.queryKey.includes("deactivation"),
  });
}

function managementQueries(client: QueryClient) {
  return client.getQueryCache().findAll({
    predicate: ({ queryKey }) =>
      queryKey[0] === "departments" &&
      ["list", "owner-candidates", "deactivation"].some((part) =>
        queryKey.includes(part),
      ),
  });
}

const managerSession = {
  user: TEST_USER,
  permissions: ["perm.workspace.create"],
  mustChangePassword: false,
  reauthenticatedAt: null,
};

async function confirmNewOwner(user: ReturnType<typeof setup>["user"]) {
  const dialog = await screen.findByRole("dialog", { name: "オーナーの変更" });
  const candidate = { name: new RegExp(MEMBER_SALES.displayName) };
  await within(dialog).findByRole("option", candidate);
  await user.selectOptions(
    within(dialog).getByRole("combobox", { name: "新しいオーナー" }),
    MEMBER_SALES.id,
  );
  await user.click(within(dialog).getByRole("button", { name: "内容を確認" }));
  await user.click(within(dialog).getByRole("button", { name: "変更する" }));
}

function ownerDialog(
  options: { reload?: () => Promise<typeof SALES>; onDone?: () => void } = {},
) {
  const onForbidden = vi.fn();
  const view = renderDepartments(
    [
      {
        path: "/departments",
        element: (
          <OwnerChangeDialog
            department={SALES}
            reloadTarget={options.reload ?? (async () => SALES)}
            userId={TEST_USER.id}
            onForbidden={onForbidden}
            onClose={vi.fn()}
            onDone={options.onDone ?? vi.fn()}
            onGone={vi.fn()}
          />
        ),
      },
    ],
    { at: "/departments", reauthenticatedAt: new Date().toISOString() },
  );
  return { ...view, onForbidden };
}

const noticeOfDenied =
  "部署を管理する権限がなくなったため、ホームに移りました。";

function startManagement(path: string) {
  const responses = respondDepartments([SALES], [MEMBER_SALES]);
  server.use(
    http.get("/api/auth/session", () =>
      HttpResponse.json({
        ...managerSession,
        reauthenticatedAt: new Date().toISOString(),
      }),
    ),
  );
  return { ...renderApp(path), responses };
}

describe("#154 コードレビュー2回目・S-24とS-08の資格喪失", () => {
  it.each([
    ["/departments", "部署管理"],
    ["/departments/new", "部署作成"],
  ])(
    "開いている %s のセッションで資格を失ったら管理キャッシュを捨ててホームに移る",
    async (path, heading) => {
      const { client } = startManagement(path);
      await screen.findByRole("heading", { name: heading });
      if (path === "/departments")
        await screen.findByText(SALES.ownerDisplayName);
      else
        await screen.findByRole("option", {
          name: new RegExp(MEMBER_SALES.displayName),
        });
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({ ...managerSession, permissions: [] }),
        ),
      );
      await act(() =>
        client.refetchQueries({ queryKey: authKeys.session, exact: true }),
      );
      expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
      expect(screen.getByRole("heading", { name: "ホーム" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: heading })).toBeNull();
      expect(managementQueries(client)).toEqual([]);
    },
  );

  it("権限の一覧を持たないセッションに置き換わったときも、資格の喪失としてホームに移る", async () => {
    const { client } = startManagement("/departments");
    await screen.findByText(SALES.ownerDisplayName);
    act(() => {
      client.setQueryData(authKeys.session, {
        user: managerSession.user,
        mustChangePassword: false,
        reauthenticatedAt: null,
      });
    });
    expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
    expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
    expect(managementQueries(client)).toEqual([]);
  });

  it("改名の送信中に画面を離れたら、取り消しを失敗として扱わず、資格の喪失にもしない", async () => {
    respondDepartments([SALES], [MEMBER_SALES]);
    const { client, user, unmount } = renderDepartments(
      [{ path: "/departments", element: <DepartmentsManager /> }],
      { at: "/departments", reauthenticatedAt: new Date().toISOString() },
    );
    const received = holdResponse();
    const answer = holdResponse();
    server.use(
      http.patch("/api/admin/departments/:id", async () => {
        received.resolve();
        await answer.promise;
        return failure(403, "FORBIDDEN", "部署を管理する権限がありません");
      }),
    );
    try {
      await user.click(
        await screen.findByRole("button", {
          name: `${SALES.name}の名前を変更`,
        }),
      );
      const input = screen.getByRole("textbox", { name: "部署名" });
      await user.clear(input);
      await user.type(input, "テスト154の離脱中の改名");
      await user.click(screen.getByRole("button", { name: "保存" }));
      await received.promise;
      unmount();
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(
        client.getQueryData(departmentKeys.managementAccess(TEST_USER.id)),
      ).not.toBe(false);
    } finally {
      answer.resolve();
    }
  });

  it.each(["候補の取得", "作成の送信"])(
    "作成画面で%sが403になったら候補、選択、入力、再認証を捨てる",
    async (operation) => {
      const { client, user, responses } = startManagement("/departments/new");
      const option = { name: new RegExp(MEMBER_SALES.displayName) };
      await screen.findByRole("option", option);
      await user.selectOptions(
        screen.getByRole("combobox", { name: "オーナー" }),
        MEMBER_SALES.id,
      );
      const input = screen.getByRole("textbox", { name: "部署名" });
      await user.type(input, "テスト154の作成中の部署");
      const forbidden = () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません");
      if (operation === "候補の取得") {
        act(() => {
          client.setQueryData(authKeys.session, managerSession);
        });
        await user.click(screen.getByRole("button", { name: "作成" }));
        await screen.findByRole("dialog", { name: "再認証" });
        server.use(
          http.get("/api/admin/departments/owner-candidates", forbidden),
        );
        await act(() =>
          client.refetchQueries({
            queryKey: departmentKeys.ownerCandidates(TEST_USER.id),
          }),
        );
        expect(responses.sent).toEqual([]);
      } else {
        server.use(http.post("/api/departments", forbidden));
        await user.click(screen.getByRole("button", { name: "作成" }));
      }
      expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
      expect(screen.queryByRole("option", option)).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(input.isConnected).toBe(false);
      expect(managementQueries(client)).toEqual([]);
      expect(client.getMutationCache().getAll()).toEqual([]);
    },
  );

  it("改名に必要な値だけを保持し、資格喪失で完了済みと終了後の管理操作だけを捨てる", async () => {
    const { client, user } = startManagement("/departments");
    async function rename(before: string, name: string) {
      await user.click(
        await screen.findByRole("button", { name: `${before}の名前を変更` }),
      );
      const input = screen.getByRole("textbox", { name: "部署名" });
      await user.clear(input);
      await user.type(input, name);
      await user.click(screen.getByRole("button", { name: "保存" }));
    }
    const first = "テスト154の改名済み";
    const pending = "テスト154の送信中";
    await rename(SALES.name, first);
    await screen.findByText("部署名を変更しました");
    const cache = client.getMutationCache();
    const completed = cache.getAll()[0];
    const other = cache.build(client, {
      mutationKey: ["other-testuser_154"],
      mutationFn: async () => "別の処理の結果",
    });
    await other.execute("別の処理");
    const otherUser = cache.build(client, {
      mutationKey: departmentKeys.write("testuser_154_other_admin"),
      mutationFn: async () => "別の利用者の処理の結果",
    });
    await otherUser.execute("別の利用者の処理");
    const refreshStarted = holdResponse();
    const refreshAnswer = holdResponse();
    const invalidate = client.invalidateQueries.bind(client);
    vi.spyOn(client, "invalidateQueries").mockImplementationOnce(
      async (...args) => {
        refreshStarted.resolve();
        await refreshAnswer.promise;
        await invalidate(...args);
      },
    );
    try {
      await rename(first, pending);
      await refreshStarted.promise;
      const ongoing = cache
        .getAll()
        .find((mutation) => mutation.state.status === "pending");
      expect(ongoing).toBeDefined();
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({ ...managerSession, permissions: [] }),
        ),
      );
      await act(() =>
        client.refetchQueries({ queryKey: authKeys.session, exact: true }),
      );
      expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
      expect(cache.getAll()).not.toContain(completed);
      expect(cache.getAll()).toContain(ongoing);
      expect(cache.getAll()).toContain(other);
      expect(cache.getAll()).toContain(otherUser);
      for (const [mutation, name, version] of [
        [completed, first, SALES.version],
        [ongoing, pending, SALES.version + 1],
      ] as const) {
        expect(mutation?.state.variables).toMatchObject({
          id: SALES.id,
          name,
          version,
        });
        expect(mutation?.state.variables).not.toHaveProperty("department");
      }
    } finally {
      refreshAnswer.resolve();
    }
    await waitFor(() => expect(cache.getAll()).toEqual([other, otherUser]));
  });
});

describe("#154 S-24・資格と画面の終了", () => {
  it("資格を確認して一覧を開いた後は、先に作られた別のクエリがあってもセッションの拒否を検知する", async () => {
    const responses = respondDepartments([SALES]);
    const view = renderDepartments(
      [
        { path: "/", element: <Home /> },
        { path: "/departments", element: <DepartmentsManager /> },
      ],
      { at: "/" },
    );
    const answer = holdResponse();
    server.use(
      http.get("/api/auth/session", async () => {
        await answer.promise;
        return HttpResponse.json(managerSession);
      }),
    );
    act(() => {
      view.client.removeQueries({ queryKey: authKeys.session, exact: true });
      view.client.setQueryData(["profile", TEST_USER.id], {
        name: "テスト154",
      });
      view.client.setQueryData(authKeys.session, {
        ...managerSession,
        permissions: undefined,
      });
    });
    try {
      await view.user.click(
        screen.getByRole("link", { name: "部署管理を開く" }),
      );
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
      expect(responses.listCalls()).toBe(0);
    } finally {
      answer.resolve();
    }
    await screen.findByText(SALES.ownerDisplayName);
    server.use(
      http.get("/api/auth/session", () =>
        HttpResponse.json({ ...managerSession, permissions: [] }),
      ),
    );
    await act(() =>
      view.client.refetchQueries({ queryKey: authKeys.session, exact: true }),
    );
    expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
    expect(managementQueries(view.client)).toEqual([]);
    expect(view.client.getQueryData(["profile", TEST_USER.id])).toEqual({
      name: "テスト154",
    });
  });

  it("終了済みの操作だけを捨てる場合は操作のキャッシュを購読し続けない", async () => {
    const client = new QueryClient();
    const cache = client.getMutationCache();
    const mutation = cache.build(client, {
      mutationKey: departmentKeys.write(TEST_USER.id),
      mutationFn: async () => "完了",
    });
    await mutation.execute("テスト154の部署");
    discardDepartmentMutations(client, TEST_USER.id);
    expect(cache.getAll()).toEqual([]);
    expect(cache.hasListeners()).toBe(false);
  });

  it("管理操作の再試行中は記録を保ち、対象外の完了を保ったまま最後の対象まで片付ける", async () => {
    const client = new QueryClient();
    const cache = client.getMutationCache();
    const key = departmentKeys.write(TEST_USER.id);
    const failing = holdResponse();
    const retrying = holdResponse();
    const retried = holdResponse();
    let first = true;
    const retry = cache.build(client, {
      mutationKey: key,
      retry: 1,
      retryDelay: 0,
      mutationFn: async () => {
        if (first) {
          first = false;
          await failing.promise;
          throw new Error("テスト154の一時的な失敗");
        }
        retrying.resolve();
        await retried.promise;
        return "完了";
      },
    });
    const withdrawn = holdResponse();
    const remove = cache.build(client, {
      mutationKey: key,
      mutationFn: async () => withdrawn.promise,
    });
    const finishing = holdResponse();
    const last = cache.build(client, {
      mutationKey: key,
      mutationFn: async () => finishing.promise,
    });
    const other = cache.build(client, {
      mutationKey: departmentKeys.write("testuser_154_other_admin"),
      mutationFn: async () => "別の処理の完了",
    });
    let removed = 0;
    const observe = cache.subscribe((event) => {
      if (event.type === "removed" && event.mutation === remove) removed += 1;
    });
    const retryExecution = retry.execute("再試行する部署");
    const removeExecution = remove.execute("外で取り消す部署");
    const lastExecution = last.execute("最後に完了する部署");
    try {
      discardDepartmentMutations(client, TEST_USER.id);
      failing.resolve();
      await retrying.promise;
      expect(cache.getAll()).toContain(retry);
      await other.execute("別の利用者の操作");
      expect(cache.getAll()).toContain(other);
      cache.remove(remove);
      expect(removed).toBe(1);
      retried.resolve();
      await retryExecution;
      expect(cache.getAll()).not.toContain(retry);
      expect(cache.getAll()).toContain(last);
      finishing.resolve();
      await lastExecution;
      expect(cache.getAll()).toEqual([other]);
      observe();
      expect(cache.hasListeners()).toBe(false);
    } finally {
      failing.resolve();
      retried.resolve();
      finishing.resolve();
      withdrawn.resolve();
      observe();
    }
    await removeExecution;
    expect(cache.hasListeners()).toBe(false);
  });

  it("作成の再認証を待っている間にセッションの資格を失ったら作成しない", async () => {
    const { client, user, responses } = startManagement("/departments/new");
    await screen.findByRole("heading", { name: "部署作成" });
    server.use(
      http.get("/api/auth/session", () => HttpResponse.json(managerSession)),
    );
    await act(async () => {
      await client.cancelQueries({ queryKey: authKeys.session, exact: true });
      client.setQueryData(authKeys.session, managerSession);
    });
    await user.type(
      screen.getByRole("textbox", { name: "部署名" }),
      "テスト154の作成",
    );
    await user.click(screen.getByRole("button", { name: "作成" }));
    const confirmation = await screen.findByRole("dialog", { name: "再認証" });
    expect(
      within(confirmation).getByRole("heading", { name: "部署の作成の再認証" }),
    ).toBeTruthy();
    const pending = client.getMutationCache().getAll()[0];
    expect(pending?.state.variables).toMatchObject({
      signal: { aborted: false },
    });
    server.use(
      http.get("/api/auth/session", () =>
        HttpResponse.json({ ...managerSession, permissions: [] }),
      ),
    );
    await act(() =>
      client.refetchQueries({ queryKey: authKeys.session, exact: true }),
    );
    expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
    expect(pending?.state.variables).toMatchObject({
      signal: { aborted: true },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(responses.sent).toEqual([]);
  });

  it.each(["候補", "送信"])(
    "作成画面で%sが拒否されたら移動を待たず入力と候補を描画しない",
    async (operation) => {
      respondDepartments([SALES], [MEMBER_SALES]);
      const { client, user } = renderDepartments(
        [{ path: "/departments/new", element: <DepartmentCreateForm /> }],
        { at: "/departments/new", reauthenticatedAt: new Date().toISOString() },
      );
      await screen.findByRole("option", {
        name: new RegExp(MEMBER_SALES.displayName),
      });
      const input = screen.getByRole("textbox", { name: "部署名" });
      await user.type(input, "テスト154の作成");
      const denied = () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません");
      if (operation === "候補") {
        server.use(http.get("/api/admin/departments/owner-candidates", denied));
        await act(() =>
          client.refetchQueries({
            queryKey: departmentKeys.ownerCandidates(TEST_USER.id),
          }),
        );
      } else {
        server.use(http.post("/api/departments", denied));
        await user.click(screen.getByRole("button", { name: "作成" }));
      }
      await waitFor(() => expect(input.isConnected).toBe(false));
      expect(screen.queryByRole("combobox", { name: "オーナー" })).toBeNull();
    },
  );

  it("作成の反映中に資格を失ったら処理が終わっても部署一覧へ移らない", async () => {
    const { client, user, responses } = startManagement("/departments/new");
    const updating = holdResponse();
    const finish = holdResponse();
    const invalidate = client.invalidateQueries.bind(client);
    vi.spyOn(client, "invalidateQueries").mockImplementationOnce(
      async (...args) => {
        updating.resolve();
        await finish.promise;
        await invalidate(...args);
      },
    );
    try {
      const input = await screen.findByRole("textbox", { name: "部署名" });
      await user.type(input, "テスト154の作成");
      await user.click(screen.getByRole("button", { name: "作成" }));
      await updating.promise;
      expect(responses.sent).toHaveLength(1);
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({ ...managerSession, permissions: [] }),
        ),
      );
      await act(() =>
        client.refetchQueries({ queryKey: authKeys.session, exact: true }),
      );
      expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
    } finally {
      finish.resolve();
    }
    await waitFor(() => expect(client.getMutationCache().getAll()).toEqual([]));
    expect(screen.getByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(screen.getByTestId("path").textContent).toBe("/");
  });

  it("作成の送信中に資格を失うと送信を中止して遅い結果を破棄する", async () => {
    const { client, user } = startManagement("/departments/new");
    const sent = holdResponse();
    const answer = holdResponse();
    server.use(
      http.post("/api/departments", async () => {
        sent.resolve();
        await answer.promise;
        return failure(403, "FORBIDDEN", "部署を管理する権限がありません");
      }),
    );
    try {
      const input = await screen.findByRole("textbox", { name: "部署名" });
      await user.type(input, "テスト154の作成");
      await user.click(screen.getByRole("button", { name: "作成" }));
      await sent.promise;
      const pending = client.getMutationCache().getAll()[0];
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({ ...managerSession, permissions: [] }),
        ),
      );
      await act(() =>
        client.refetchQueries({ queryKey: authKeys.session, exact: true }),
      );
      expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
      expect(pending?.state.variables).toMatchObject({
        signal: { aborted: true },
      });
    } finally {
      answer.resolve();
    }
    await waitFor(() => expect(client.getMutationCache().getAll()).toEqual([]));
    expect(screen.getByTestId("path").textContent).toBe("/");
  });

  it("中止済みの部署作成を送信しない", async () => {
    const responses = respondDepartments();
    const abort = new AbortController();
    abort.abort();
    await expect(
      createDepartment({ name: "テスト154", description: "" }, abort.signal),
    ).rejects.toBeDefined();
    expect(responses.sent).toEqual([]);
  });

  it.each(["改名", "交代"])(
    "送信した%sの応答が資格喪失の後に来ても処理を再開しない",
    async (operation) => {
      const view = setup();
      const sent = holdResponse();
      const answer = holdResponse();
      const response = async () => {
        sent.resolve();
        await answer.promise;
        return failure(403, "FORBIDDEN", "部署を管理する権限がありません");
      };
      server.use(
        http.get("/api/admin/departments/owner-candidates", () =>
          HttpResponse.json({ items: [MEMBER_SALES], nextCursor: null }),
        ),
        http.patch(base, response),
        http.put(`/api/departments/${SALES.id}/owner`, response),
      );
      try {
        if (operation === "改名") {
          await view.user.click(
            await screen.findByRole("button", {
              name: `${SALES.name}の名前を変更`,
            }),
          );
          await view.user.type(
            screen.getByRole("textbox", { name: "部署名" }),
            "テスト154",
          );
          await view.user.click(screen.getByRole("button", { name: "保存" }));
        } else {
          await view.user.click(
            await screen.findByRole("button", {
              name: `${SALES.name}のオーナーを変更`,
            }),
          );
          await confirmNewOwner(view.user);
        }
        await sent.promise;
        const submitted = view.client.getMutationCache().getAll()[0];
        expect(submitted?.state.variables).toMatchObject({
          signal: { aborted: false },
        });
        server.use(
          http.get("/api/auth/session", () =>
            HttpResponse.json({ ...managerSession, permissions: [] }),
          ),
        );
        await act(() =>
          view.client.refetchQueries({
            queryKey: authKeys.session,
            exact: true,
          }),
        );
        expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
        expect(submitted?.state.variables).toMatchObject({
          signal: { aborted: true },
        });
      } finally {
        answer.resolve();
      }
      expect(screen.getByRole("heading", { name: "ホーム" })).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() =>
        expect(view.client.getMutationCache().getAll()).toEqual([]),
      );
    },
  );

  it("再確認で資格を回復した後の新しい拒否も処理する", async () => {
    const view = setup({
      read: () => failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
    });
    const open = async () =>
      view.user.click(
        await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
      );
    await open();
    await screen.findByText(noticeOfDenied);
    await view.user.click(screen.getByRole("link", { name: "部署管理を開く" }));
    await open();
    expect(await screen.findByText(noticeOfDenied)).toBeTruthy();
    expect(managementQueries(view.client)).toEqual([]);
  });

  it.each(["未確定", "権限なし"])(
    "ログインが分からない間と資格が%sの間は管理一覧を取得しない",
    async (state) => {
      const responses = respondDepartments();
      const { client } = renderLeaveGuard(
        <ReauthProvider>
          <DepartmentsManager />
        </ReauthProvider>,
      );
      expect(client.getQueryState(authKeys.session)).toBeUndefined();
      const withoutPermission = { ...managerSession, permissions: [] };
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json(withoutPermission),
        ),
      );
      await act(async () => {
        client.setQueryData(
          authKeys.session,
          state === "未確定"
            ? { ...managerSession, permissions: undefined }
            : withoutPermission,
        );
        await client.refetchQueries({ queryKey: authKeys.session });
      });
      expect(screen.queryByRole("link", { name: "部署を作成" })).toBeNull();
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
      expect(responses.listCalls()).toBe(0);
    },
  );

  it("通常の一覧表示では拒否後に使う資格の再確認を開始しない", async () => {
    respondDepartments([SALES]);
    const answer = holdResponse();
    server.use(
      http.get("/api/auth/session", async () => {
        await answer.promise;
        return HttpResponse.json(managerSession);
      }),
    );
    const { client } = renderLeaveGuard(
      <ReauthProvider>
        <DepartmentsManager />
      </ReauthProvider>,
    );
    try {
      act(() => {
        client.setQueryData(authKeys.session, managerSession);
      });
      expect(await screen.findByText(SALES.ownerDisplayName)).toBeTruthy();
      expect(
        client.isFetching({
          queryKey: departmentKeys.managementAccess(TEST_USER.id),
        }),
      ).toBe(0);
    } finally {
      answer.resolve();
    }
  });

  it("一覧から資格を失うと拒否前の画面を履歴から外し、管理と関係のない取得は続ける", async () => {
    const view = setup();
    await screen.findByText(SALES.ownerDisplayName);
    const response = holdResponse();
    const unrelated = view.client
      .fetchQuery({
        queryKey: ["profile", "testuser_154"],
        queryFn: async ({ signal }) => {
          await response.promise;
          return signal.aborted ? "中止" : "完了";
        },
      })
      .catch((error: unknown) => error);
    server.use(
      http.get("/api/admin/departments", () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      ),
    );
    try {
      await act(() =>
        view.client.refetchQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === "departments" && queryKey.includes("list"),
        }),
      );
      await screen.findByRole("heading", { name: "ホーム" });
      await view.user.click(screen.getByRole("button", { name: "履歴を戻る" }));
      expect(screen.getByRole("heading", { name: "ホーム" })).toBeTruthy();
      expect(managementQueries(view.client)).toEqual([]);
    } finally {
      response.resolve();
    }
    expect(await unrelated).toBe("完了");
  });

  it("別の利用者の管理資格では元の利用者の拒否を解除しない", async () => {
    const view = setup({
      read: () => failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
    });
    await screen.findByText(SALES.ownerDisplayName);
    const other = {
      ...managerSession,
      user: {
        id: "01JTESTUSER000000000000155",
        displayName: "テスト管理者155",
        loginId: "testuser_154_other",
      },
    };
    server.use(http.get("/api/auth/session", () => HttpResponse.json(other)));
    await view.user.click(
      screen.getByRole("button", { name: `${SALES.name}を無効化` }),
    );
    await screen.findByRole("heading", { name: "ホーム" });
    await waitFor(() =>
      expect(view.client.getQueryData(authKeys.session)).toMatchObject({
        user: { id: other.user.id },
      }),
    );
    const deferred = holdResponse();
    server.use(
      http.get("/api/auth/session", async () => {
        await deferred.promise;
        return HttpResponse.json(managerSession);
      }),
    );
    try {
      act(() => {
        view.client.setQueryData(authKeys.session, managerSession);
      });
      await view.user.click(
        screen.getByRole("link", { name: "部署管理を開く" }),
      );
      expect(
        await screen.findByRole("button", {
          name: "部署を管理する権限をもう一度確認する",
        }),
      ).toBeTruthy();
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
    } finally {
      deferred.resolve();
    }
  });

  it("画面を移る前にセッションの資格を失ったら改名の再認証を取り消す", async () => {
    const view = setup({ recent: false });
    const reauthRequests = respondReauth();
    const sends = vi.fn();
    server.use(
      http.patch(base, () => {
        sends();
        return HttpResponse.json({
          id: SALES.id,
          name: SALES.name,
          version: 4,
          updatedAt: new Date().toISOString(),
        });
      }),
    );
    await view.user.click(
      await screen.findByRole("button", { name: `${SALES.name}の名前を変更` }),
    );
    const input = screen.getByRole("textbox", { name: "部署名" });
    await view.user.type(input, "改名テスト154");
    await view.user.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByRole("dialog", { name: "再認証" });
    const operation = view.client
      .getMutationCache()
      .getAll()
      .find((mutation) => mutation.state.status === "pending");
    expect(operation?.state.variables).toMatchObject({
      signal: { aborted: false },
    });
    act(() => {
      view.client.setQueryData(authKeys.session, {
        ...managerSession,
        permissions: [],
      });
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
    );
    expect(operation?.state.variables).toMatchObject({
      signal: { aborted: true },
    });
    expect(sends).not.toHaveBeenCalled();
    expect(reauthRequests.calls()).toBe(0);
  });

  it("資格の再確認中にセッションが消えたら、キャッシュの復元だけでは拒否を解除しない", async () => {
    const view = setup({
      read: () => failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
    });
    await screen.findByText(SALES.ownerDisplayName);
    const cancelling = holdResponse();
    const cancelled = holdResponse();
    const cancelQueries = view.client.cancelQueries.bind(view.client);
    vi.spyOn(view.client, "cancelQueries").mockImplementation(
      async (filters, options) => {
        if (filters?.queryKey === authKeys.session) {
          cancelling.resolve();
          await cancelled.promise;
        }
        await cancelQueries(filters, options);
      },
    );
    try {
      await view.user.click(
        screen.getByRole("button", { name: `${SALES.name}を無効化` }),
      );
      await screen.findByRole("heading", { name: "ホーム" });
      await cancelling.promise;
      act(() => {
        view.client.removeQueries({ queryKey: authKeys.session, exact: true });
      });
    } finally {
      cancelled.resolve();
    }
    await waitFor(() =>
      expect(
        view.client.isFetching({
          queryKey: departmentKeys.managementAccess(TEST_USER.id),
        }),
      ).toBe(0),
    );
    act(() => {
      view.client.setQueryData(authKeys.session, managerSession);
    });
    await view.user.click(screen.getByRole("link", { name: "部署管理を開く" }));
    expect(
      await screen.findByRole("button", {
        name: "部署を管理する権限をもう一度確認する",
      }),
    ).toBeTruthy();
    expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
  });

  it("無効化を開いたときに一つ前の操作の案内を消す", async () => {
    respondDepartments([SALES]);
    server.use(http.get(`${base}/deactivation`, allowed));
    const { user } = renderDepartments(
      [{ path: "/departments", element: <DepartmentsManager /> }],
      {
        at: "/departments",
        initialState: DEPARTMENT_CREATED_STATE,
      },
    );
    expect(await screen.findByText("部署を作成しました")).toBeTruthy();
    await user.click(
      await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
    );
    await screen.findByRole("dialog", { name: "部署の無効化" });
    expect(screen.queryByText("部署を作成しました")).toBeNull();
  });

  it("オーナー変更を再確認するときの拒否を親画面に伝える", async () => {
    respondDepartments([SALES], [MEMBER_SALES], { conflictAt: 1 });
    const view = ownerDialog({
      reload: async () => {
        throw {
          status: 403,
          code: "FORBIDDEN",
          message: "部署を管理する権限がありません",
        };
      },
    });
    await confirmNewOwner(view.user);
    await waitFor(() => expect(view.onForbidden).toHaveBeenCalledOnce());
    expect(
      screen.getByRole("button", { name: "変更する" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("オーナー候補が拒否されたら遷移の前にもダイアログを描画しない", async () => {
    respondDepartments([SALES], [MEMBER_SALES]);
    server.use(
      http.get("/api/admin/departments/owner-candidates", () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      ),
    );
    const view = ownerDialog();
    await waitFor(() => expect(view.onForbidden).toHaveBeenCalledOnce());
    expect(screen.queryByRole("dialog", { name: "オーナーの変更" })).toBeNull();
    expect(
      screen.queryByRole("option", {
        name: new RegExp(MEMBER_SALES.displayName),
      }),
    ).toBeNull();
  });

  it("オーナー変更の反映を待つ間に画面を閉じたら完了処理を呼ばない", async () => {
    const responses = respondDepartments([SALES], [MEMBER_SALES]);
    const onDone = vi.fn();
    const view = ownerDialog({ onDone });
    const updating = holdResponse();
    const refresh = holdResponse();
    const completed = holdResponse();
    const invalidate = view.client.invalidateQueries.bind(view.client);
    vi.spyOn(view.client, "invalidateQueries").mockImplementationOnce(
      async (...args) => {
        updating.resolve();
        await refresh.promise;
        await invalidate(...args);
      },
    );
    const unsubscribe = view.client.getMutationCache().subscribe((event) => {
      if (event.type === "updated" && event.mutation.state.status === "success")
        completed.resolve();
    });
    try {
      await confirmNewOwner(view.user);
      await updating.promise;
      expect(responses.sent).toHaveLength(1);
      view.unmount();
      await act(async () => {
        refresh.resolve();
        await completed.promise;
      });
      expect(onDone).not.toHaveBeenCalled();
    } finally {
      refresh.resolve();
      unsubscribe();
    }
  });
});

describe("#154 S-24・部署の無効化", () => {
  it("有効な部署だけに無効化の操作があり、開くたびに未達の条件を確認する", async () => {
    server.use(
      http.get(`${base}/reassignment-targets`, () =>
        HttpResponse.json({
          items: [
            {
              kind: "case",
              id: "01JTE2E00000000000154C0001",
              title: "[UNIT_TEST]案件154c",
              caseNumber: "QRC-261212-0001",
              status: "active",
              departments: [SALES],
            },
            {
              kind: "case_request",
              id: "01JTE2E00000000000154C0002",
              title: "[UNIT_TEST]申請154c-1",
              caseNumber: null,
              status: "pending",
              departments: [SALES],
            },
            {
              kind: "case_request",
              id: "01JTE2E00000000000154C0003",
              title: "[UNIT_TEST]申請154c-2",
              caseNumber: null,
              status: "pending",
              departments: [SALES],
            },
          ],
          nextCursor: null,
          targetToken: "a".repeat(64),
        }),
      ),
    );
    const view = setup({
      read: () =>
        HttpResponse.json({
          ...eligible,
          memberCount: 2,
          ownerHandedOver: false,
          caseCount: 1,
          requestCount: 2,
          canDeactivate: false,
        }),
    });
    const dialog = await view.open();
    expect(
      await within(dialog).findByText("所属している社員：2人"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText("オーナー：引き継ぎが必要です"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText("付け替えが必要な案件・申請：3件"),
    ).toBeTruthy();
    expect(confirm(dialog).hasAttribute("disabled")).toBe(true);
    expect(
      screen.queryByRole("button", { name: `${DEV.name}を無効化` }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /削除/ })).toBeNull();
    await view.user.click(
      within(dialog).getByRole("button", { name: "キャンセル" }),
    );
    await view.open();
    await waitFor(() => expect(view.readCount()).toBe(2));
  });

  it("再認証して取得時の版を1回送り、再読み込みなしで有効から無効になる", async () => {
    const reauth = respondReauth();
    const view = setup({ recent: false, read: allowed });
    const invalidation = vi.spyOn(view.client, "invalidateQueries");
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    const identity = await screen.findByRole("dialog", { name: "再認証" });
    expect(view.writes).toEqual([]);
    await view.user.type(
      within(identity).getByLabelText("パスワード"),
      TEST_PASSWORD,
    );
    await view.user.click(
      within(identity).getByRole("button", { name: "再認証" }),
    );
    expect(await screen.findByText("部署を無効にしました")).toBeTruthy();
    expect(within(rows()[1]!).getByText("無効", { exact: false })).toBeTruthy();
    expect(view.writes).toEqual([{ version: 7 }]);
    expect(reauth.calls()).toBe(1);
    expect(view.readCount()).toBe(1);
    for (const queryKey of [
      ["departments"],
      ["channels"],
      ["channel-folders"],
      ["cases"],
      ["case-requests"],
      ["case-request-choices", "departments"],
    ]) {
      expect(invalidation).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey }),
      );
    }
    expect(screen.queryByRole("dialog", { name: "部署の無効化" })).toBeNull();
  });

  it("C-240 4 の競合時は無効にせず、条件を取り直してサーバーの説明を表示する", async () => {
    const message = "他の人が先に更新しました。読み込み直してください";
    const view = setup({
      read: (call) =>
        call === 1
          ? allowed()
          : HttpResponse.json({
              ...eligible,
              version: 8,
              memberCount: 1,
              canDeactivate: false,
            }),
      write: () => failure(409, "CONFLICT", message),
    });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      message,
    );
    expect(
      await within(dialog).findByText("所属している社員：1人"),
    ).toBeTruthy();
    expect(confirm(dialog).hasAttribute("disabled")).toBe(true);
    expect(view.writes).toEqual([{ version: 7 }]);
  });

  it("C-240 2・7 の読み込みに失敗したときは手動で再試行し、404 で一覧へ戻る", async () => {
    const view = setup({
      read: (call) =>
        call === 1
          ? failure(500, "INTERNAL", "取得できません")
          : failure(404, "NOT_FOUND", "部署が見つかりません"),
    });
    const dialog = await view.open();
    expect(
      await within(dialog).findByText("無効化の条件を読み込めませんでした"),
    ).toBeTruthy();
    expect(confirm(dialog).hasAttribute("disabled")).toBe(true);
    await view.user.click(
      within(dialog).getByRole("button", { name: "もう一度読み込む" }),
    );
    expect(
      await screen.findByText(
        "対象の部署が見つからないか、無効になりました。一覧を確かめてください",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "部署の無効化" })).toBeNull();
  });

  it("C-240 3 の送信失敗を知らせ、自動で再送しない", async () => {
    const view = setup({ write: () => HttpResponse.error() });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    expect(
      await within(dialog).findByText(
        "送れませんでした。もう一度お試しください",
      ),
    ).toBeTruthy();
    expect(view.writes).toEqual([{ version: 7 }]);
  });

  it("C-240 6 の再認証を取り消したら、ダイアログを保って送らない", async () => {
    const view = setup({ recent: false });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    const identity = await screen.findByRole("dialog", { name: "再認証" });
    await view.user.click(
      within(identity).getByRole("button", { name: "キャンセル" }),
    );
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    expect(view.writes).toEqual([]);
  });

  it("C-240 5 の取得で資格を失ったら、取得済みの条件と送信前の再認証を破棄する", async () => {
    const view = setup({
      recent: false,
      read: (call) =>
        call === 1
          ? allowed()
          : failure(403, "FORBIDDEN", "この操作を行う権限がありません"),
    });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    await screen.findByRole("dialog", { name: "再認証" });
    await act(async () => {
      await view.client.refetchQueries({
        predicate: (query) => query.queryKey.includes("deactivation"),
      });
    });
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(
      screen.getByText(
        "部署を管理する権限がなくなったため、ホームに移りました。",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("所属している社員：0人")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(conditionsQueries(view.client)).toEqual([]);
    expect(view.writes).toEqual([]);
  });

  it("C-240 5 の送信で資格を失ったら、条件を消してホームに移る", async () => {
    const view = setup({
      write: () => failure(403, "FORBIDDEN", "この操作を行う権限がありません"),
    });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(
      screen.getByText(
        "部署を管理する権限がなくなったため、ホームに移りました。",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("所属している社員：0人")).toBeNull();
    expect(conditionsQueries(view.client)).toEqual([]);
    expect(view.writes).toEqual([{ version: 7 }]);
  });

  it("#154 レビュー重大1・C-240 5: 管理一覧が先に403になったら、条件と送信前の再認証を破棄する", async () => {
    const readStarted = holdResponse();
    const readAnswer = holdResponse();
    const view = setup({
      recent: false,
      read: async (call) => {
        if (call > 1) {
          readStarted.resolve();
          await readAnswer.promise;
        }
        return allowed();
      },
    });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    await screen.findByRole("dialog", { name: "再認証" });
    server.use(
      http.get("/api/admin/departments", () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      ),
    );
    const lateRead = view.client.refetchQueries({
      predicate: ({ queryKey }) => queryKey.includes("deactivation"),
    });
    await readStarted.promise;
    try {
      await act(async () => {
        await view.client.refetchQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === "departments" && queryKey.includes("list"),
        });
      });

      expect(
        await screen.findByRole("heading", { name: "ホーム" }),
      ).toBeTruthy();
      expect(managementQueries(view.client)).toEqual([]);
    } finally {
      await act(async () => {
        readAnswer.resolve();
        await lateRead;
      });
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
    expect(managementQueries(view.client)).toEqual([]);
    expect(view.writes).toEqual([]);
  });

  it("#154 レビュー重大1・C-240 5: 条件が403になったら一覧の全ページと候補を捨て、セッションの判定を待つ", async () => {
    const view = setup({
      read: () => failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
    });
    let listCalls = 0;
    server.use(
      http.get("/api/admin/departments", ({ request }) => {
        listCalls += 1;
        const cursor = new URL(request.url).searchParams.get("cursor");
        return HttpResponse.json({
          items: [SALES],
          nextCursor: cursor === null ? "page-2" : null,
        });
      }),
      http.get("/api/admin/departments/owner-candidates", () =>
        HttpResponse.json({ items: [MEMBER_DEV], nextCursor: null }),
      ),
    );
    await view.user.click(
      await screen.findByRole("button", { name: "次のページ" }),
    );
    await view.user.click(
      await screen.findByRole("button", {
        name: `${SALES.name}のオーナーを変更`,
      }),
    );
    const owners = await screen.findByRole("dialog", {
      name: "オーナーの変更",
    });
    await within(owners).findByRole("option", {
      name: new RegExp(MEMBER_DEV.displayName),
    });
    await view.user.click(
      within(owners).getByRole("button", { name: "キャンセル" }),
    );
    const sessionStarted = holdResponse();
    const sessionAnswer = holdResponse();
    server.use(
      http.get("/api/auth/session", async () => {
        sessionStarted.resolve();
        await sessionAnswer.promise;
        return HttpResponse.json({
          user: TEST_USER,
          permissions: ["perm.workspace.create"],
          mustChangePassword: false,
          reauthenticatedAt: null,
        });
      }),
    );

    try {
      await view.user.click(
        screen.getByRole("button", { name: `${SALES.name}を無効化` }),
      );
      await screen.findByRole("heading", { name: "ホーム" });
      expect(managementQueries(view.client)).toEqual([]);
      await sessionStarted.promise;
      await view.user.click(
        screen.getByRole("link", { name: "部署管理を開く" }),
      );
      expect(screen.getByRole("status").textContent).toBe(
        "部署を管理する権限を確認しています",
      );
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
      expect(
        screen.queryByRole("button", { name: `${SALES.name}を無効化` }),
      ).toBeNull();
      expect(listCalls).toBe(2);
    } finally {
      sessionAnswer.resolve();
    }
    expect(await screen.findByText(SALES.ownerDisplayName)).toBeTruthy();
    expect(listCalls).toBe(3);
  });

  it.each([500, 200])(
    "#154 レビュー重大1・C-240 5: セッションから資格を確認できないときは管理データを表示しない（%s）",
    async (status) => {
      const view = setup({
        read: () => failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      });
      await screen.findByText(SALES.ownerDisplayName);
      server.use(
        http.get("/api/auth/session", () =>
          status === 500
            ? failure(500, "INTERNAL", "セッションを確認できません")
            : HttpResponse.json({
                user: TEST_USER,
                permissions: [],
                mustChangePassword: false,
                reauthenticatedAt: null,
              }),
        ),
      );
      await view.user.click(
        screen.getByRole("button", {
          name: `${SALES.name}を無効化`,
        }),
      );
      await screen.findByRole("heading", { name: "ホーム" });
      await view.user.click(
        screen.getByRole("link", { name: "部署管理を開く" }),
      );
      const retry = await screen.findByRole("button", {
        name: "部署を管理する権限をもう一度確認する",
      });
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
      expect(managementQueries(view.client)).toEqual([]);
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({
            user: TEST_USER,
            permissions: ["perm.workspace.create"],
            mustChangePassword: false,
            reauthenticatedAt: null,
          }),
        ),
      );
      await view.user.click(retry);
      expect(await screen.findByText(SALES.ownerDisplayName)).toBeTruthy();
    },
  );

  it("#154 レビュー重大1・C-240 5: オーナー候補の取得が403になった場合も管理一覧を破棄する", async () => {
    const view = setup();
    server.use(
      http.get("/api/admin/departments/owner-candidates", () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      ),
    );
    await view.user.click(
      await screen.findByRole("button", {
        name: `${SALES.name}のオーナーを変更`,
      }),
    );
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(managementQueries(view.client)).toEqual([]);
  });

  it("#154 レビュー重大1: 別の利用者になったら前の利用者の管理一覧と候補を出さない", async () => {
    const view = setup();
    server.use(
      http.get("/api/admin/departments/owner-candidates", () =>
        HttpResponse.json({ items: [MEMBER_DEV], nextCursor: null }),
      ),
    );
    async function owners(name: string) {
      await view.user.click(
        await screen.findByRole("button", { name: `${name}のオーナーを変更` }),
      );
      return screen.findByRole("dialog", { name: "オーナーの変更" });
    }
    const previousOwners = await owners(SALES.name);
    const previousOption = { name: new RegExp(MEMBER_DEV.displayName) };
    await within(previousOwners).findByRole("option", previousOption);
    await view.user.click(
      within(previousOwners).getByRole("button", { name: "キャンセル" }),
    );
    const next = {
      user: {
        id: "01JTESTUSER000000000000154",
        displayName: "テスト管理者154",
        loginId: "testuser_154_next_admin",
      },
      permissions: ["perm.workspace.create"],
      mustChangePassword: false,
      reauthenticatedAt: null,
    };
    const list = holdResponse();
    const candidates = holdResponse();
    server.use(
      http.get("/api/auth/session", () => HttpResponse.json(next)),
      http.get("/api/admin/departments", async () => {
        await list.promise;
        return HttpResponse.json({ items: [DEV], nextCursor: null });
      }),
      http.get("/api/admin/departments/owner-candidates", async () => {
        await candidates.promise;
        return HttpResponse.json({ items: [MEMBER_SALES], nextCursor: null });
      }),
    );

    try {
      act(() => {
        view.client.setQueryData(authKeys.session, next);
      });
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
      expect(
        screen.queryByRole("button", { name: `${SALES.name}を無効化` }),
      ).toBeNull();
    } finally {
      list.resolve();
    }
    expect(await screen.findByText(DEV.ownerDisplayName)).toBeTruthy();
    const currentOwners = await owners(DEV.name);
    try {
      expect(
        within(currentOwners).queryByRole("option", previousOption),
      ).toBeNull();
    } finally {
      candidates.resolve();
    }
    expect(
      await within(currentOwners).findByRole("option", {
        name: new RegExp(MEMBER_SALES.displayName),
      }),
    ).toBeTruthy();
  });

  it("#154 レビュー重大1・C-240 5: 部署名の送信が403になった場合も入力と管理一覧を破棄する", async () => {
    const view = setup({ recent: false });
    respondReauth();
    server.use(
      http.patch(base, () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      ),
    );
    await view.user.click(
      await screen.findByRole("button", {
        name: `${SALES.name}の名前を変更`,
      }),
    );
    const name = screen.getByRole("textbox", { name: "部署名" });
    await view.user.clear(name);
    await view.user.type(name, "テスト部署154の新しい名前");
    await view.user.click(screen.getByRole("button", { name: "保存" }));
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    expect(
      within(reauth).getByRole("heading", { name: "部署名の変更の再認証" }),
    ).toBeTruthy();
    await view.user.type(
      within(reauth).getByLabelText("パスワード"),
      TEST_PASSWORD,
    );
    await view.user.click(
      within(reauth).getByRole("button", { name: "再認証" }),
    );
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "部署名" })).toBeNull();
    expect(managementQueries(view.client)).toEqual([]);
  });

  it.each([true, false])(
    "#154 レビュー重大1: オーナーの送信で拒否された場合と再認証中に一覧で拒否された場合に選択を破棄する（%s）",
    async (recent) => {
      const view = setup({ recent });
      const writes: string[] = [];
      server.use(
        http.get("/api/admin/departments/owner-candidates", () =>
          HttpResponse.json({ items: [MEMBER_SALES], nextCursor: null }),
        ),
        http.put(`/api/departments/${SALES.id}/owner`, () => {
          writes.push(SALES.id);
          return failure(403, "FORBIDDEN", "部署を管理する権限がありません");
        }),
      );
      await view.user.click(
        await screen.findByRole("button", {
          name: `${SALES.name}のオーナーを変更`,
        }),
      );
      const owner = await screen.findByRole("dialog", {
        name: "オーナーの変更",
      });
      await within(owner).findByRole("option", {
        name: new RegExp(MEMBER_SALES.displayName),
      });
      await view.user.selectOptions(
        within(owner).getByRole("combobox", { name: "新しいオーナー" }),
        MEMBER_SALES.id,
      );
      await view.user.click(
        within(owner).getByRole("button", { name: "内容を確認" }),
      );
      await view.user.click(
        within(owner).getByRole("button", { name: "変更する" }),
      );
      if (!recent) {
        const reauth = await screen.findByRole("dialog", { name: "再認証" });
        expect(
          within(reauth).getByRole("heading", {
            name: "オーナーの変更の再認証",
          }),
        ).toBeTruthy();
        server.use(
          http.get("/api/admin/departments", () =>
            failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
          ),
        );
        await act(() =>
          view.client.refetchQueries({
            predicate: ({ queryKey }) =>
              queryKey[0] === "departments" && queryKey.includes("list"),
          }),
        );
      }
      expect(
        await screen.findByRole("heading", { name: "ホーム" }),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(writes).toEqual(recent ? [SALES.id] : []);
    },
  );

  it("#154 レビュー重大1: 利用者を確かめるまで部署作成でもオーナー候補を取得しない", async () => {
    const fixture = respondDepartments();
    const { client } = renderLeaveGuard(
      <ReauthProvider>
        <DepartmentCreateForm />
      </ReauthProvider>,
    );
    expect(screen.getByRole("combobox", { name: "オーナー" })).toBeTruthy();
    expect(
      client.isFetching({
        predicate: ({ queryKey }) => queryKey.includes("owner-candidates"),
      }),
    ).toBe(0);
    expect(fixture.candidateCalls()).toBe(0);
    act(() => {
      client.setQueryData(authKeys.session, { user: TEST_USER });
    });
    await screen.findByRole("option", {
      name: new RegExp(MEMBER_SALES.displayName),
    });
    expect(fixture.candidateCalls()).toBe(1);
  });

  it("#154 レビュー重大1: 中止された改名とオーナー変更を送信しない", async () => {
    const fixture = respondDepartments();
    const controller = new AbortController();
    controller.abort();
    await expect(
      renameDepartment(
        SALES.id,
        { name: "テスト154", version: 3 },
        controller.signal,
      ),
    ).rejects.toBeDefined();
    await expect(
      changeDepartmentOwner(
        SALES.id,
        { ownerUserId: MEMBER_SALES.id, version: 3 },
        controller.signal,
      ),
    ).rejects.toBeDefined();
    expect(fixture.sent).toEqual([]);
  });
});
