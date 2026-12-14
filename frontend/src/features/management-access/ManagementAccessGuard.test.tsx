// #506 AC-1・AC-2（F-0）：管理画面の資格喪失の共通の守り（C-240 の 5）。
// 画面全体の喪失では、中身を外す → その画面の取得と書き込みを捨てる → 再認証などの待ちを中止する → ホームへ置き換えで移る → 理由を一度だけ出す。
// データは架空。API は MSW の応答だけを使う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { authKeys, useSession } from "../auth";
import { server } from "../../test/server";
import {
  ManagementAccessGuard,
  ManagementAccessLostNotice,
  useManagementAccess,
  reportForbiddenRead,
  type ManagementAccess,
} from ".";

const PERMISSION = "perm.channel.edit";
const OWNER = {
  id: "01JTEST506OWNER00000000001",
  displayName: "testuser_506_owner",
  loginId: "testuser_506_owner",
};
const OTHER = {
  id: "01JTEST506OTHER00000000001",
  displayName: "testuser_506_other",
  loginId: "testuser_506_other",
};
const LOST_TEXT =
  "チャンネルを管理する権限がなくなったため、ホームに移りました。";
const SECRET = "[UNIT_TEST_506]管理の中身";

const session = (permissions: string[], user = OWNER) => ({
  user,
  permissions,
  mustChangePassword: false,
  reauthenticatedAt: null,
});

/** GET /api/auth/session の応答を、テストの途中で差し替えられるようにする */
function respondSession(initial = session([PERMISSION])) {
  const state: { body: ReturnType<typeof session> | "error" } = {
    body: initial,
  };
  const calls = { count: 0 };
  server.use(
    http.get("/api/auth/session", () => {
      calls.count += 1;
      return state.body === "error"
        ? HttpResponse.json({ code: "INTERNAL", message: "x" }, { status: 500 })
        : HttpResponse.json(state.body);
    }),
  );
  return { state, calls };
}

const held: { access?: ManagementAccess } = {};

function Probe({ error }: { error?: unknown }) {
  const access = useManagementAccess();
  const { onForbidden } = access;
  useEffect(() => {
    if (error)
      void reportForbiddenRead(Promise.reject(error), onForbidden).catch(
        () => undefined,
      );
  }, [error, onForbidden]);
  useEffect(() => {
    held.access = access;
  });
  return <p>{SECRET}</p>;
}

/** アプリの RequireAuth と同じく、守りの外側でセッションを取得する */
function RequireSession({ children }: { children: ReactNode }) {
  useSession();
  return children;
}

function Home() {
  const navigate = useNavigate();
  return (
    <>
      <h1>ホーム</h1>
      <ManagementAccessLostNotice />
      <button type="button" onClick={() => void navigate("/guarded")}>
        管理画面を開く
      </button>
      <button type="button" onClick={() => void navigate(-1)}>
        履歴を戻る
      </button>
    </>
  );
}

function setup(
  options: {
    error?: unknown;
    forget?: ReturnType<typeof vi.fn>;
    permissions?: string[];
    client?: QueryClient;
  } = {},
) {
  const sessions = respondSession(session(options.permissions ?? [PERMISSION]));
  const client =
    options.client ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  const forget =
    options.forget ??
    vi.fn(() => ({
      queries: [{ queryKey: ["test-506-data"] }],
      mutations: { mutationKey: ["test-506-write"] },
    }));
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/start", "/guarded"]} initialIndex={1}>
        <RequireSession>
          <Routes>
            <Route path="/start" element={<h1>はじめの画面</h1>} />
            <Route path="/" element={<Home />} />
            <Route
              path="/guarded"
              element={
                <ManagementAccessGuard
                  permission={PERMISSION}
                  kind="channelManage"
                  forget={forget as never}
                  fallback={<p>ページが見つかりません</p>}
                >
                  <Probe error={options.error} />
                </ManagementAccessGuard>
              }
            />
          </Routes>
        </RequireSession>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, user, forget, sessions };
}

async function open() {
  await screen.findByText(SECRET);
  await waitFor(() => expect(held.access).toBeDefined());
  return held.access as ManagementAccess;
}

describe("#506 AC-1 ManagementAccessGuard（画面全体の喪失）", () => {
  it("#506 AC-1・AC-2: onForbidden で、中身を外し、取得と書き込みを捨てて、ホームに移り、理由を一度だけ出す", async () => {
    const { client, forget, user } = setup();
    client.setQueryData(["test-506-data"], SECRET);
    const access = await open();
    let abortedInSameCall = false;
    act(() => {
      access.onForbidden();
      abortedInSameCall = access.signal.aborted;
      access.onForbidden();
    });
    expect(abortedInSameCall).toBe(true);
    expect((await screen.findByRole("status")).textContent).toContain(
      LOST_TEXT,
    );
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(forget).toHaveBeenCalledTimes(1);
    expect(forget).toHaveBeenCalledWith(OWNER.id);
    expect(client.getQueryData(["test-506-data"])).toBeUndefined();
    // 履歴を置き換えて移るため、戻っても管理画面の中身は出ない
    await user.click(screen.getByRole("button", { name: "履歴を戻る" }));
    expect(
      await screen.findByRole("heading", { name: "はじめの画面" }),
    ).toBeTruthy();
    expect(screen.queryByText(SECRET)).toBeNull();
  });

  it("#506 AC-1: 同じ利用者のセッションの取り直しで権限が消えたら、同じように喪失する", async () => {
    const { client, forget, sessions } = setup();
    await open();
    sessions.state.body = session([]);
    await act(() => client.refetchQueries({ queryKey: authKeys.session }));
    expect((await screen.findByRole("status")).textContent).toContain(
      LOST_TEXT,
    );
    expect(forget).toHaveBeenCalledTimes(1);
  });

  it("#506 AC-2: 別の利用者のセッションに替わっても、喪失の扱いをしない", async () => {
    const { client, forget, sessions } = setup();
    await open();
    sessions.state.body = session([], OTHER);
    await act(() => client.refetchQueries({ queryKey: authKeys.session }));
    expect(forget).not.toHaveBeenCalled();
    expect(screen.queryByText(LOST_TEXT)).toBeNull();
  });

  it("#506 AC-2: 喪失の後は、入り直しても中身を出さず、確かめ直せたら出す（合図は作り直す）", async () => {
    const { user, sessions } = setup();
    const access = await open();
    // サーバーで権限が外れている。移った後の確かめでも権限は無い
    sessions.state.body = session([]);
    act(() => access.onForbidden());
    await screen.findByText(LOST_TEXT);
    held.access = undefined;
    await user.click(screen.getByRole("button", { name: "管理画面を開く" }));
    expect(screen.queryByText(SECRET)).toBeNull();
    const retry = await screen.findByRole("button", {
      name: "チャンネルを管理する権限をもう一度確認する",
    });
    sessions.state.body = session([PERMISSION]);
    await user.click(retry);
    const restored = await open();
    expect(restored.signal.aborted).toBe(false);
  });

  it("#506 AC-2: 利用者ごとの印であり、次の利用者には持ち越さない", async () => {
    const client = new QueryClient();
    client.setQueryData(
      ["management-access", "channelManage", OTHER.id],
      false,
    );
    setup({ client });
    expect(await screen.findByText(SECRET)).toBeTruthy();
  });

  it("#506 AC-1: 権限が無いのに開いた場合は、喪失ではなく fallback（C-240 の 7）", async () => {
    const { forget } = setup({ permissions: [] });
    expect(await screen.findByText("ページが見つかりません")).toBeTruthy();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(forget).not.toHaveBeenCalled();
  });

  it("#506 AC-1: 一覧の取得が 403 FORBIDDEN なら喪失", async () => {
    const { forget } = setup({
      error: { status: 403, code: "FORBIDDEN", message: "x" },
    });
    expect((await screen.findByRole("status")).textContent).toContain(
      LOST_TEXT,
    );
    expect(forget).toHaveBeenCalledTimes(1);
  });

  it("#506 AC-2: 403 REAUTH_REQUIRED は喪失ではない（捨てない・止めない・送り直さない）", async () => {
    const { forget, sessions } = setup({
      error: { status: 403, code: "REAUTH_REQUIRED", message: "x" },
    });
    const access = await open();
    const before = sessions.calls.count;
    expect(screen.getByText(SECRET)).toBeTruthy();
    expect(forget).not.toHaveBeenCalled();
    expect(access.signal.aborted).toBe(false);
    expect(sessions.calls.count).toBe(before);
  });

  it("#506 AC-2: 守りの外で useManagementAccess を使うと失敗する", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = new QueryClient();
    expect(() =>
      render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    ).toThrow();
    spy.mockRestore();
  });
});

describe("#506 AC-2 recheck（書き込みの拒否の後の確かめ）", () => {
  it("#506 AC-1: 権限が無ければ lost を返し、喪失の片付けをする", async () => {
    const { forget, sessions } = setup();
    const access = await open();
    sessions.state.body = session([]);
    let answer: unknown;
    await act(async () => {
      answer = await access.recheck();
    });
    expect(answer).toEqual({ kind: "lost" });
    expect(forget).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(LOST_TEXT)).toBeTruthy();
  });

  it("#506 AC-2: 権限が残っていれば kept を返し、何もしない", async () => {
    const { forget } = setup();
    const access = await open();
    let answer: unknown;
    await act(async () => {
      answer = await access.recheck();
    });
    expect(answer).toEqual({ kind: "kept" });
    expect(forget).not.toHaveBeenCalled();
    expect(screen.getByText(SECRET)).toBeTruthy();
  });

  it("#506 AC-2: 確かめの取得が失敗したら unknown を返し、何もしない", async () => {
    const { forget, sessions } = setup();
    const access = await open();
    sessions.state.body = "error";
    let answer: unknown;
    await act(async () => {
      answer = await access.recheck();
    });
    expect(answer).toEqual({ kind: "unknown" });
    expect(forget).not.toHaveBeenCalled();
  });
});
