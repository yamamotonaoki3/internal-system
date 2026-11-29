// #391 AC-6（計画 plan391b の 5-1 節・8-2 節。#342 の計画レビュー1回目の重大1・#391 の計画レビュー1回目の重大1 の再発を防ぐ）：
// セッションの Query は、中断の信号（Query の文脈の signal）を読まない。信号を読むと、TanStack Query は、最後の観察者が外れたときに取得を取り消し、
// 取り直しの答えが採用されない（S-17 を離れた後の確かめ・409 の後の取り直しが、答えを失う）。対象は、実際に登録される取得の関数：
//   useSession・409 の後の取り直しの prepareQuery（build）・prefetchQuery・refetchQueries・テストの準備の既定の関数（page-restore-harness の newRestoreClient）。
// 1. 登録された取得の関数を、信号の読み取りを数える文脈で呼び、読み取りが0回であること
// 2. 本物の Query で取得を進め、最後の観察者を外した後も、取得が終わって、その答えが採用されること
// どちらも、今の main でも通る（今の動きを守るテスト）。データはすべて架空（testuser_391_・[UNIT_TEST]）。
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  type QueryFunction,
  type QueryFunctionContext,
  type QueryKey,
} from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newRestoreClient } from "../../test/page-restore-harness";
import { server } from "../../test/server";
import { useSession } from "./hooks/useSession";
import {
  confirmSessionUserAfterMismatch,
  createSessionUserMismatchHandler,
} from "./session-user-mismatch-handler";

const SESSION_KEY = ["auth", "session"] as const;
const USER = {
  id: "01JTESTUSER391000000000SG1",
  displayName: "testuser_391_signal",
  loginId: "testuser_391_signal",
};
const sessionOf = (displayName: string) => ({
  user: { ...USER, displayName },
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
});

let clients: QueryClient[];

function newClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return client;
}

function wrapperOf(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

/** セッションの取得。gates を先頭から使って保留する。displayName は、何回目の応答か（答えが採用されたか）を見分ける */
function respondSession() {
  const state = { calls: 0, gates: [] as Promise<void>[] };
  server.use(
    http.get("/api/auth/session", async () => {
      state.calls += 1;
      const call = state.calls;
      const waiting = state.gates.shift();
      if (waiting !== undefined) await waiting;
      return HttpResponse.json(sessionOf(`testuser_391_answer_${call}`));
    }),
  );
  return state;
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** 信号の読み取りを数える Query の文脈 */
function recordingContext(client: QueryClient) {
  const controller = new AbortController();
  let reads = 0;
  const context: QueryFunctionContext<QueryKey> = {
    client,
    queryKey: SESSION_KEY,
    meta: undefined,
    get signal() {
      reads += 1;
      return controller.signal;
    },
  };
  return { context, reads: () => reads };
}

function isQueryFunction(
  value: unknown,
): value is QueryFunction<unknown, QueryKey> {
  return typeof value === "function";
}

/** 登録された取得の関数を、信号の読み取りを数える文脈で呼ぶ */
async function signalReadsOf(
  client: QueryClient,
  queryFn: unknown,
): Promise<number> {
  if (!isQueryFunction(queryFn))
    throw new Error("[UNIT_TEST]391 取得の関数が登録されていません");
  const recording = recordingContext(client);
  await queryFn(recording.context);
  return recording.reads();
}

function registeredQueryFn(client: QueryClient): unknown {
  return client.getQueryCache().find({ queryKey: SESSION_KEY, exact: true })
    ?.options.queryFn;
}

beforeEach(() => {
  clients = [];
});
afterEach(() => {
  for (const client of clients) client.clear();
});

describe("#391 AC-6 計画 8-2 の1：登録された取得の関数は、信号を読まない", () => {
  it("#391 AC-6: useSession が登録した取得の関数は、信号を読まない（今の main でも通る）", async () => {
    respondSession();
    const client = newClient();
    const { result } = renderHook(() => useSession(), {
      wrapper: wrapperOf(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(await signalReadsOf(client, registeredQueryFn(client))).toBe(0);
  });

  it("#391 AC-6: 409 の後の取り直しで、build と prefetchQuery に渡す取得の関数は、信号を読まない（今の main でも通る）", async () => {
    respondSession();
    const client = newClient();
    const build = vi.spyOn(client.getQueryCache(), "build");
    const prefetch = vi.spyOn(client, "prefetchQuery");
    createSessionUserMismatchHandler({
      queryClient: client,
      onOtherUser: vi.fn(),
    });
    // 一度も取得していないので、取り直しは prefetchQuery を通る
    await confirmSessionUserAfterMismatch();
    const built = build.mock.calls
      .map(([, options]) => options)
      .filter((options) => options.queryKey?.[0] === "auth");
    expect(built.length).toBeGreaterThan(0);
    for (const options of built)
      expect(await signalReadsOf(client, options.queryFn)).toBe(0);
    expect(prefetch).toHaveBeenCalled();
    for (const [options] of prefetch.mock.calls)
      expect(await signalReadsOf(client, options.queryFn)).toBe(0);
  });

  it("#391 AC-6: 409 の後の取り直しの refetchQueries が使う取得の関数（取得済みのセッションの Query の関数）は、信号を読まない（今の main でも通る）", async () => {
    respondSession();
    const client = newClient();
    const { result } = renderHook(() => useSession(), {
      wrapper: wrapperOf(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const refetch = vi.spyOn(client, "refetchQueries");
    createSessionUserMismatchHandler({
      queryClient: client,
      onOtherUser: vi.fn(),
    });
    await confirmSessionUserAfterMismatch();
    // 取得済みで観察者のいるセッションの Query は、prefetchQuery ではなく refetchQueries で取り直す。そのとき使うのは、Query に登録された関数
    expect(refetch).toHaveBeenCalled();
    expect(await signalReadsOf(client, registeredQueryFn(client))).toBe(0);
  });

  it("#391 AC-6: テストの準備の既定の取得の関数（newRestoreClient の setQueryDefaults）は、信号を読まない（今の main でも通る）", async () => {
    respondSession();
    const client = newRestoreClient(false);
    clients.push(client);
    expect(
      await signalReadsOf(client, client.getQueryDefaults(SESSION_KEY).queryFn),
    ).toBe(0);
  });
});

describe("#391 AC-6 計画 8-2 の2：最後の観察者を外しても、取得は終わり、その答えが採用される", () => {
  it("#391 AC-6: useSession の取得の途中で、最後の観察者（部品）を外しても、取得は終わり、答えがキャッシュに入る（今の main でも通る）", async () => {
    const session = respondSession();
    const held = gate();
    session.gates.push(held.promise);
    const client = newClient();
    const { unmount } = renderHook(() => useSession(), {
      wrapper: wrapperOf(client),
    });
    await waitFor(() => expect(session.calls).toBe(1));
    unmount();
    held.release();
    await waitFor(() =>
      expect(client.getQueryState(SESSION_KEY)).toMatchObject({
        status: "success",
        fetchStatus: "idle",
        data: { user: { displayName: "testuser_391_answer_1" } },
      }),
    );
  });

  it("#391 AC-6: 409 の後の取り直し（refetchQueries）の途中で、最後の観察者を外しても、取り直しの答えが採用され、確かめは same で終わる（unknown にならない。今の main でも通る）", async () => {
    const session = respondSession();
    const client = newClient();
    const { result, unmount } = renderHook(() => useSession(), {
      wrapper: wrapperOf(client),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    createSessionUserMismatchHandler({
      queryClient: client,
      onOtherUser: vi.fn(),
    });
    const held = gate();
    session.gates.push(held.promise);
    const confirming = confirmSessionUserAfterMismatch();
    await waitFor(() => expect(session.calls).toBe(2));
    unmount();
    held.release();
    await expect(confirming).resolves.toBe("same");
    expect(client.getQueryState(SESSION_KEY)).toMatchObject({
      status: "success",
      data: { user: { displayName: "testuser_391_answer_2" } },
    });
  });

  it("#391 AC-6: テストの準備の既定の取得の関数で取得している途中に、最後の観察者を外しても、答えが採用される（今の main でも通る）", async () => {
    const session = respondSession();
    const held = gate();
    session.gates.push(held.promise);
    const client = newRestoreClient(false);
    clients.push(client);
    const { unmount } = renderHook(
      () => useQuery({ queryKey: SESSION_KEY, retry: false }),
      { wrapper: wrapperOf(client) },
    );
    await waitFor(() => expect(session.calls).toBe(1));
    unmount();
    held.release();
    await waitFor(() =>
      expect(client.getQueryState(SESSION_KEY)).toMatchObject({
        status: "success",
        fetchStatus: "idle",
        data: { user: { displayName: "testuser_391_answer_1" } },
      }),
    );
  });
});
