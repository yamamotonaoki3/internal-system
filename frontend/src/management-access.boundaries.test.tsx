// #506 AC-1・AC-2：資格喪失の守りの境目。何を捨てて何を残すか、喪失として扱わない場合、後始末を確かめる。
// データは架空。API は MSW の応答だけを使う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useEffect } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { authKeys, useSession } from "./features/auth";
import { ChannelFolderAccessGuard } from "./features/channel-folders";
import {
  linkAbort,
  ManagementAccessGuard,
  ManagementAccessLostNotice,
  useManagementAccess,
  useReportForbiddenRead,
  type ManagementAccess,
} from "./features/management-access";
import { server } from "./test/server";

const PERMISSION = "perm.channel.edit";
const user = (name: string, n: number) => ({
  id: `01JTEST506BOUND00000000${String(n).padStart(3, "0")}`,
  displayName: name,
  loginId: name,
});
const OWNER = user("testuser_506_owner", 1);
const OTHER = user("testuser_506_other", 2);
const SECRET = "[UNIT_TEST_506]管理の中身";
const session = (permissions: string[], who = OWNER) => ({
  user: who,
  permissions,
  mustChangePassword: false,
  reauthenticatedAt: null,
});

function respondSession(permissions: string[] = [PERMISSION]) {
  const state = {
    body: session(permissions),
    wait: undefined as Promise<void> | undefined,
  };
  server.use(
    http.get("/api/auth/session", async () => {
      await state.wait;
      return HttpResponse.json(state.body);
    }),
  );
  return state;
}

const held: { access?: ManagementAccess } = {};

function Probe({ error }: { error?: unknown }) {
  const access = useManagementAccess();
  useReportForbiddenRead(error);
  useEffect(() => {
    held.access = access;
  });
  return <p>{SECRET}</p>;
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

async function openGuard(
  options: {
    error?: unknown;
    accessKey?: (userId: string) => readonly unknown[];
  } = {},
) {
  held.access = undefined;
  const sessions = respondSession();
  const client = newClient();
  const forget = vi.fn(() => ({
    queries: [{ queryKey: ["test-506-data"] }],
    mutations: { mutationKey: ["test-506-write"] },
  }));
  function Screen() {
    useSession();
    return (
      <ManagementAccessGuard
        permission={PERMISSION}
        kind="channelManage"
        forget={forget}
        accessKey={options.accessKey}
      >
        {() => <Probe error={options.error} />}
      </ManagementAccessGuard>
    );
  }
  const events = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/guarded"]}>
        <Routes>
          <Route path="/guarded" element={<Screen />} />
          <Route path="/" element={<h1>ホーム</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText(SECRET);
  await waitFor(() => expect(held.access).toBeDefined());
  return {
    client,
    forget,
    sessions,
    events,
    access: () => held.access as ManagementAccess,
  };
}

describe("#506 AC-2 共通の守りの境目", () => {
  it.each([
    ["文字列", "[UNIT_TEST_506]"],
    ["null", null],
    ["code の無いもの", { status: 403 }],
    ["500", { status: 500, code: "INTERNAL" }],
  ])("#506 AC-2: 取得の失敗が%sなら喪失にしない", async (_, error) => {
    const { forget } = await openGuard({ error });
    expect(forget).not.toHaveBeenCalled();
    expect(screen.getByText(SECRET)).toBeTruthy();
  });

  it("#506 AC-1: 拒否の印は、種類と利用者ごとのキーに置く", async () => {
    const { client, access, sessions } = await openGuard();
    sessions.body = session([]);
    act(() => access().onForbidden());
    expect(
      client.getQueryData(["management-access", "channelManage", OWNER.id]),
    ).toBe(false);
  });

  it("#506 AC-1: 指定したキーがあれば、そこに印を置く", async () => {
    const accessKey = (userId: string) => ["test-506-mark", userId] as const;
    const { client, access, forget, sessions } = await openGuard({
      accessKey,
    });
    sessions.body = session([]);
    act(() => access().onForbidden());
    expect(client.getQueryData(accessKey(OWNER.id))).toBe(false);
    expect(
      client.getQueryData(["management-access", "channelManage", OWNER.id]),
    ).toBeUndefined();
    expect(forget).toHaveBeenCalledTimes(1);
  });

  it("#506 AC-2: セッションが別の利用者に替わった後の拒否は、捨てない", async () => {
    const { client, access, forget } = await openGuard();
    const old = access();
    act(() => {
      client.setQueryData(authKeys.session, session([], OTHER));
      old.onForbidden();
    });
    expect(forget).not.toHaveBeenCalled();
    expect(old.signal.aborted).toBe(false);
  });

  it("#506 AC-2: 確かめ直しの答えが別の利用者なら unknown で、捨てない", async () => {
    const { access, forget, sessions } = await openGuard();
    sessions.body = session([], OTHER);
    let answer: unknown;
    await act(async () => {
      answer = await access().recheck();
    });
    expect(answer).toEqual({ kind: "unknown" });
    expect(forget).not.toHaveBeenCalled();
  });

  it("#506 AC-2: セッションのキャッシュが無ければ unknown", async () => {
    const { client, access, forget } = await openGuard();
    const old = access();
    let answer: unknown;
    await act(async () => {
      client.removeQueries({ queryKey: authKeys.session });
      answer = await old.recheck();
    });
    expect(answer).toEqual({ kind: "unknown" });
    expect(forget).not.toHaveBeenCalled();
  });

  it("#506 AC-2: 権限が残るセッションの更新や、ほかのキーの更新では喪失にしない", async () => {
    const { client, forget } = await openGuard();
    act(() => {
      client.setQueryData(authKeys.session, session([PERMISSION]));
      client.setQueryData(["test-506-other"], session([]));
    });
    expect(forget).not.toHaveBeenCalled();
  });
});

describe("#506 AC-1 移った理由の知らせ", () => {
  function CurrentLocation() {
    const { pathname, search, hash, state } = useLocation();
    return (
      <p data-testid="where">
        {pathname}
        {search}
        {hash}
        {JSON.stringify(state)}
      </p>
    );
  }
  function show(state: unknown) {
    render(
      <MemoryRouter
        initialEntries={[
          { pathname: "/", search: "?q=1", hash: "#top", state },
        ]}
      >
        <ManagementAccessLostNotice />
        <CurrentLocation />
      </MemoryRouter>,
    );
    return () => screen.getByTestId("where").textContent;
  }

  it("#506 AC-1: 読んだら履歴の印を消し、パス・検索・位置は残す", async () => {
    const where = show({ managementAccessLost: "channelFolder" });
    expect(screen.getByRole("status").textContent).toBe(
      "共通フォルダを管理する権限がなくなったため、ホームに移りました。",
    );
    await waitFor(() => expect(where()).toBe("/?q=1#topnull"));
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it.each([
    ["印が無い", null],
    ["文字列の state", "managementAccessLost"],
    ["別の項目だけ", { other: 1 }],
    ["知らない種類", { managementAccessLost: "toString" }],
    ["文字列でない種類", { managementAccessLost: 1 }],
  ])("#506 AC-1: %sなら何も出さず、履歴も書き換えない", async (_, state) => {
    const where = show(state);
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => {});
    expect(where()).toBe(`/?q=1#top${JSON.stringify(state)}`);
  });
});

describe("#506 AC-2 linkAbort の後始末", () => {
  it("#506 AC-2: 親には一度だけの処理を登録し、子が先に止まったら外す", () => {
    const parent = new AbortController();
    const add = vi.spyOn(parent.signal, "addEventListener");
    const remove = vi.spyOn(parent.signal, "removeEventListener");
    const child = linkAbort(parent.signal);
    expect(add).toHaveBeenCalledWith("abort", expect.any(Function), {
      once: true,
    });
    const listener = add.mock.calls[0][1];
    expect(remove).not.toHaveBeenCalled();
    child.abort();
    expect(remove).toHaveBeenCalledWith("abort", listener);
  });

  it("#506 AC-2: すでに止まった親には、何も登録しない", () => {
    const parent = new AbortController();
    parent.abort();
    const add = vi.spyOn(parent.signal, "addEventListener");
    linkAbort(parent.signal);
    expect(add).not.toHaveBeenCalled();
  });
});

describe("#506 AC-1・AC-2 共通フォルダの守りが捨てる範囲", () => {
  const PERM = "perm.channel.folder.manage";

  it("#506 AC-2: 自分の管理の一覧と書き込みだけを捨て、ほかは残す", async () => {
    held.access = undefined;
    const sessions = respondSession([PERM]);
    const client = newClient();
    const keys = {
      mine: ["channel-folders", OWNER.id, "test", "manage"],
      sidebar: ["channel-folders", OWNER.id, "test", "normal"],
      others: ["channel-folders", OTHER.id, "test", "manage"],
    };
    for (const key of Object.values(keys)) client.setQueryData(key, SECRET);
    const write = (mutationKey: unknown[]) =>
      client.getMutationCache().build(client, { mutationKey });
    const mine = write(["channel-folder-write", OWNER.id]);
    const theirs = write(["channel-folder-write", OTHER.id]);
    const longer = write(["channel-folder-write", OWNER.id, "other"]);
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/guarded"]}>
          <Routes>
            <Route
              path="/guarded"
              element={
                <ChannelFolderAccessGuard fallback={null}>
                  <Probe />
                </ChannelFolderAccessGuard>
              }
            />
            <Route path="/" element={<h1>ホーム</h1>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText(SECRET);
    sessions.body = session([]);
    act(() => (held.access as ManagementAccess).onForbidden());
    await screen.findByRole("heading", { name: "ホーム" });
    expect(client.getQueryData(keys.mine)).toBeUndefined();
    expect(client.getQueryData(keys.sidebar)).toBe(SECRET);
    expect(client.getQueryData(keys.others)).toBe(SECRET);
    const left = client.getMutationCache().getAll();
    expect(left).not.toContain(mine);
    expect(left).toContain(theirs);
    expect(left).toContain(longer);
  });
});
