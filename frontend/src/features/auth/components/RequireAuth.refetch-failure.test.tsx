// #355 T2：認証の枠が、成功の後の一時的な失敗では入力を保ち、確かめられないときには隠す。
import {
  onlineManager,
  QueryClientProvider,
  type QueryClient,
} from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setExpectedUserIdProvider,
  setSessionUserMismatchHandler,
  setUnauthenticatedHandler,
} from "../../../services/api-client";
import {
  afterSessionRoundTrip355,
  newSessionClient355,
  respondSession355,
  SESSION_355,
  type SessionAnswer355,
} from "../../../test/session-refetch-harness";
import { installSessionTrust } from "../session-trust";
import {
  confirmSessionUserAfterMismatch,
  createSessionUserMismatchHandler,
} from "../session-user-mismatch-handler";
import { RequireAuth } from "./RequireAuth";

const clients: QueryClient[] = [];
const stops: (() => void)[] = [];
const FAILED = "ログイン状態を確認できませんでした。";

function Memo() {
  const [value, setValue] = useState("");
  return (
    <label>
      メモ
      <input value={value} onChange={(event) => setValue(event.target.value)} />
    </label>
  );
}

function renderGuarded(tracked = true) {
  const client = newSessionClient355();
  clients.push(client);
  if (tracked) stops.push(installSessionTrust(client));
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route
            path="/"
            element={
              <RequireAuth>
                <Memo />
              </RequireAuth>
            }
          />
          <Route path="/login" element={<p>ログイン画面</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, user: userEvent.setup() };
}

async function opened(tracked = true) {
  const world = respondSession355();
  const app = renderGuarded(tracked);
  const input = await screen.findByLabelText<HTMLInputElement>("メモ");
  await waitFor(() => expect(app.client.isFetching()).toBe(0));
  await app.user.type(input, "[[UNIT_TEST]355書きかけのメモ");
  return { ...app, world, input };
}

async function refetch(client: QueryClient) {
  await act(async () => {
    await client.refetchQueries({ queryKey: ["auth", "session"] });
  });
  await afterSessionRoundTrip355();
}

function expectSameMemo(input: HTMLInputElement) {
  expect(input.isConnected).toBe(true);
  expect(screen.getByLabelText("メモ")).toBe(input);
  expect(input.value).toBe("[UNIT_TEST]355書きかけのメモ");
  expect(document.activeElement).toBe(input);
  expect(screen.queryByText(FAILED)).toBeNull();
}

function expectHidden() {
  expect(screen.getByText(FAILED)).toBeTruthy();
  expect(screen.getByRole("button", { name: "再試行" })).toBeTruthy();
  expect(screen.queryByLabelText("メモ")).toBeNull();
}

function confirmation(client: QueryClient) {
  createSessionUserMismatchHandler({
    queryClient: client,
    onOtherUser: vi.fn(),
  });
}

beforeEach(() => {
  onlineManager.setOnline(true);
  setExpectedUserIdProvider(() => undefined);
  setSessionUserMismatchHandler(() => undefined);
  setUnauthenticatedHandler(() => undefined);
});
afterEach(async () => {
  cleanup();
  for (const client of clients) await client.cancelQueries();
  for (const stop of stops.splice(0)) stop();
  for (const client of clients.splice(0)) client.clear();
  onlineManager.setOnline(true);
});

describe("#355 T2 セッションの取り直しと認証の枠", () => {
  it.each(["network", 500, 503] as const)(
    "#355 AC-1・AC-2: 取得済みのセッションの取り直しが %s で終わっても、同じ入力要素と値が残り、「ログイン状態を確認できませんでした。」に入れ替わらない",
    async (answer) => {
      const { client, world, input } = await opened();
      const before = client.getQueryData(["auth", "session"]);
      world.answer = answer;
      await refetch(client);
      expect(client.getQueryState(["auth", "session"])).toMatchObject({
        status: "error",
        fetchStatus: "idle",
      });
      expect(client.getQueryData(["auth", "session"])).toBe(before);
      expect(client.getQueryData(["auth", "session"])).toEqual(SESSION_355);
      expectSameMemo(input);
    },
  );

  it("#355 AC-1・AC-2: ウィンドウに戻ったとき（visibilitychange）の取り直しが通信の失敗で終わっても、同じ入力要素と値が残る", async () => {
    const { client, world, input } = await opened();
    const before = world.calls;
    world.answer = "network";
    act(() => window.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => {
      expect(world.calls).toBe(before + 1);
      expect(client.getQueryState(["auth", "session"])?.status).toBe("error");
    });
    await afterSessionRoundTrip355();
    expectSameMemo(input);
  });

  it("#355 AC-2: 保っている間に取り直しが成功すると、Query が success に戻り、同じ入力要素と値のまま", async () => {
    const { client, world, input } = await opened();
    world.answer = "network";
    await refetch(client);
    expectSameMemo(input);
    world.answer = "success";
    await refetch(client);
    expect(client.getQueryState(["auth", "session"])?.status).toBe("success");
    expectSameMemo(input);
  });

  it("#355 AC-2: 一時的な失敗が 2 回続いても、同じ入力要素と値のまま", async () => {
    const { client, world, input } = await opened();
    world.answer = "network";
    await refetch(client);
    expectSameMemo(input);
    world.answer = 500;
    await refetch(client);
    expectSameMemo(input);
  });

  it("#355 AC-3: 取得済みの後の取り直しが 401 UNAUTHENTICATED なら、/login へ移り、中身を出さない", async () => {
    const { client, world } = await opened();
    world.answer = 401;
    await refetch(client);
    expect(await screen.findByText("ログイン画面")).toBeTruthy();
    expect(screen.queryByLabelText("メモ")).toBeNull();
  });

  it.each([403, 404, 409, 429, "invalid"] as const)(
    "#355 AC-3: 取得済みの後の取り直しが %s なら、いまどおり「ログイン状態を確認できませんでした。」と「再試行」に替わり、中身を出さない",
    async (answer) => {
      const { client, world } = await opened();
      world.answer = answer;
      await refetch(client);
      await screen.findByText(FAILED);
      expectHidden();
    },
  );

  it("#355 AC-3: 隠した後は、取り直しが通信の失敗で終わっても隠したまま。成功すると、中身が出る", async () => {
    const { client, world } = await opened();
    world.answer = 403;
    await refetch(client);
    await screen.findByText(FAILED);
    expectHidden();
    world.answer = "network";
    await refetch(client);
    expectHidden();
    world.answer = "success";
    await refetch(client);
    expect(await screen.findByLabelText("メモ")).toBeTruthy();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("#355 AC-3: 409 の後の確かめが通信の失敗で終わると、失敗が一時的でも、中身を隠す", async () => {
    const { client, world } = await opened();
    confirmation(client);
    world.answer = "network";
    await act(async () => {
      expect(await confirmSessionUserAfterMismatch()).toBe("unknown");
    });
    await screen.findByText(FAILED);
    expectHidden();
    await refetch(client);
    expectHidden();
  });

  it.each([
    ["通信の失敗", "network"],
    ["503", 503],
  ] satisfies [string, SessionAnswer355][])(
    "#355 AC-3: 409 の後の確かめの取得が一時停止したまま確かめが終わり、再接続の後にその取得が %s で終わると、中身を隠す",
    async (_label, answer) => {
      const { client, world, input } = await opened();
      confirmation(client);
      onlineManager.setOnline(false);
      await act(async () => {
        expect(await confirmSessionUserAfterMismatch()).toBe("unknown");
      });
      expect(client.getQueryState(["auth", "session"])?.fetchStatus).toBe(
        "paused",
      );
      expectSameMemo(input);
      world.answer = answer;
      act(() => onlineManager.setOnline(true));
      await screen.findByText(FAILED);
      expectHidden();
    },
  );

  it("#355 AC-4: 取得済みのデータがない状態の通信の失敗は、いまどおり「ログイン状態を確認できませんでした。」と「再試行」になる", async () => {
    const world = respondSession355();
    world.answer = "network";
    const { user } = renderGuarded();
    await screen.findByText(FAILED);
    expectHidden();
    world.answer = "success";
    await user.click(screen.getByRole("button", { name: "再試行" }));
    expect(await screen.findByLabelText("メモ")).toBeTruthy();
  });

  it("#355 AC-2: 初回のパスワード変更の画面でも、取り直しの通信の失敗で、入力した値が残り、知らせが出る", async () => {
    const world = respondSession355({
      ...SESSION_355,
      mustChangePassword: true,
    });
    const { client, user } = renderGuarded();
    const password =
      await screen.findByLabelText<HTMLInputElement>("現在のパスワード");
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await user.type(password, "TestPass123!");
    world.answer = "network";
    await refetch(client);
    expect(password.isConnected).toBe(true);
    expect(screen.getByLabelText("現在のパスワード")).toBe(password);
    expect(password.value).toBe("TestPass123!");
    expect(document.activeElement).toBe(password);
    expect(
      await screen.findByText(
        "ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "確認し直す" })).toBeTruthy();
  });

  it("#355 AC-3: 見張りを登録していない組み立てでは、取得済みの後の通信の失敗で、いまどおり隠す", async () => {
    const { client, world } = await opened(false);
    world.answer = "network";
    await refetch(client);
    await screen.findByText(FAILED);
    expectHidden();
  });
});
