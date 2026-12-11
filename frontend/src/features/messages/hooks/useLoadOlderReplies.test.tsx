import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import {
  apiErrorResponse,
  message,
  reply,
  type TestMessage,
} from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { respondThreadReadOnly } from "../../../test/thread-handlers";
import { newClient, renderPane } from "../../../test/thread-harness";
import { authKeys } from "../../auth";
import { useLoadOlderReplies } from "./useLoadOlderReplies";
import type { ThreadRepliesData } from "./useThreadReplies";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const PARENT = message(1);
const LATEST = reply(PARENT, 20, { body: "[UNIT_TEST] 最新の返信" });
const OLDER = reply(PARENT, 10, { body: "[UNIT_TEST] 過去の返信" });
const NEWEST = reply(PARENT, 30, { body: "[UNIT_TEST] 別の人の新着" });
const key = ["messages", "thread", PARENT.id];
const BUTTON = { name: "以前の返信を表示" };

function page(items: TestMessage[], nextCursor: string | null = null) {
  return HttpResponse.json({
    items,
    nextCursor,
    hasMore: false,
    parent: PARENT,
    joined: true,
    roomWritable: true,
    caseId: null,
    caseRoom: false,
    replyBlockedReason: null,
  });
}

function setup() {
  const received = deferred<void>();
  const older = deferred<Response>();
  const cursors: string[] = [];
  let poll: () => Response | Promise<Response> = () => page([]);
  let pollCount = 0;
  respondThreadReadOnly();
  server.use(
    http.get("/api/messages/:messageId/replies", ({ request }) => {
      const params = new URL(request.url).searchParams;
      const cursor = params.get("cursor");
      if (cursor !== null) {
        cursors.push(cursor);
        if (cursor !== "older") return page([]);
        if (cursors.length > 1) return page([OLDER]);
        received.resolve();
        return older.promise;
      }
      if (!params.has("after")) return page([LATEST], "older");
      pollCount++;
      return poll();
    }),
  );
  const view = renderPane(PARENT.id);
  return {
    ...view,
    older,
    received,
    cursors,
    pollCount: () => pollCount,
    pollWith: (response: () => Response | Promise<Response>) => {
      poll = response;
    },
    refetch: () =>
      view.client.refetchQueries({
        queryKey: key,
        type: "active",
      }),
  };
}

async function start(view: ReturnType<typeof setup>) {
  await view.user.click(await screen.findByRole("button", BUTTON));
  await view.received.promise;
}

it.each([true, false])(
  "#436 2-8 AC-3 FE-15: 古い側と新着がどちらから届いても両方を保つ。古い側が先=%s",
  async (olderFirst) => {
    const view = setup();
    await start(view);
    const inFlight = deferred<Response>();
    const pollReceived = deferred<void>();
    view.pollWith(() => {
      pollReceived.resolve();
      return inFlight.promise;
    });
    const polling = view.refetch();
    await pollReceived.promise;
    if (olderFirst) {
      view.older.resolve(page([OLDER], "next"));
      await screen.findByText("[UNIT_TEST] 過去の返信");
    }
    inFlight.resolve(page([NEWEST]));
    await act(() => polling);
    if (!olderFirst) view.older.resolve(page([OLDER], "next"));
    await screen.findByText("[UNIT_TEST] 過去の返信");
    view.pollWith(() => page([NEWEST]));
    await act(view.refetch);
    expect(await screen.findByText("[UNIT_TEST] 別の人の新着")).toBeDefined();
    expect(screen.getByText("[UNIT_TEST] 過去の返信")).toBeDefined();
    await view.user.click(screen.getByRole("button", BUTTON));
    await waitFor(() => expect(view.cursors).toEqual(["older", "next"]));
  },
);

it("#436 2-8 AC-3 FE-15: 通常の取得中にも古い返信を要求できる", async () => {
  const view = setup();
  const button = await screen.findByRole("button", BUTTON);
  const inFlight = deferred<Response>();
  const pollReceived = deferred<void>();
  view.pollWith(() => {
    pollReceived.resolve();
    return inFlight.promise;
  });
  const polling = view.refetch();
  await pollReceived.promise;
  try {
    await view.user.click(button);
    await waitFor(() => expect(view.cursors).toEqual(["older"]));
    view.older.resolve(page([OLDER]));
    expect(await screen.findByText("[UNIT_TEST] 過去の返信")).toBeDefined();
  } finally {
    inFlight.resolve(page([]));
    await act(() => polling);
  }
});

it.each([false, true])(
  "#436 2-8 AC-3 FE-15: 重複した返信の現在の内容を保つ。削除済み=%s",
  async (deleted) => {
    const view = setup();
    await start(view);
    const words = "[UNIT_TEST] 編集済みの返信";
    const update = {
      ...LATEST,
      body: deleted ? null : words,
      deleted,
      reactions: deleted
        ? []
        : [
            {
              kind: "emoji" as const,
              count: 1,
              value: "👍",
              reactedByMe: false,
              users: [],
            },
          ],
    };
    act(() => {
      view.client.setQueryData<ThreadRepliesData>(key, (thread) =>
        thread === undefined ? undefined : { ...thread, replies: [update] },
      );
    });
    view.older.resolve(page([LATEST, OLDER]));
    await screen.findByText("[UNIT_TEST] 過去の返信");
    expect(view.client.getQueryData(key)).toMatchObject({
      replies: [OLDER, update],
    });
    expect(screen.queryByText("[UNIT_TEST] 最新の返信")).toBeNull();
  },
);

it("#436 2-8 AC-3 FE-15: 別の読み込みで進んだカーソルを遅い応答で戻さない", async () => {
  const view = setup();
  await start(view);
  act(() => {
    view.client.setQueryData<ThreadRepliesData>(key, (thread) =>
      thread === undefined ? undefined : { ...thread, olderCursor: "advanced" },
    );
  });
  await act(async () => view.older.resolve(page([OLDER], "stale")));
  await waitFor(() => expect(view.client.isMutating()).toBe(0));
  expect(screen.queryByText("[UNIT_TEST] 過去の返信")).toBeNull();
  expect(view.client.getQueryData(key)).toMatchObject({
    olderCursor: "advanced",
  });
});

it("#436 2-8 AC-3・AC-5 FE-15: 取り消し直後に始まった取得を古い応答で上書きしない", async () => {
  const view = setup();
  await start(view);
  const fetching = deferred<Response>();
  view.pollWith(() => fetching.promise);
  const cancel = view.client.cancelQueries.bind(view.client);
  const spy = vi
    .spyOn(view.client, "cancelQueries")
    .mockImplementationOnce(async (filters, options) => {
      await cancel(filters, options);
      void view.refetch();
    });
  try {
    await act(async () => view.older.resolve(page([OLDER], "stale")));
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(view.pollCount()).toBe(1);
    expect(view.client.getQueryState(key)?.fetchStatus).toBe("fetching");
    expect(view.client.getQueryData(key)).toMatchObject({
      olderCursor: "older",
    });
    expect(screen.queryByText("[UNIT_TEST] 過去の返信")).toBeNull();
    expect(
      await screen.findByText(/最新の状態を確かめられないため/),
    ).toBeDefined();
  } finally {
    fetching.resolve(page([]));
    spy.mockRestore();
  }
});

it("#436 2-8 AC-3 FE-15: 古い返信の反映で他の問い合わせを取り消さない", async () => {
  const view = setup();
  await start(view);
  const another = deferred<string>();
  const anotherKey = [...key, "test-related"];
  const running = view.client
    .fetchQuery({ queryKey: anotherKey, queryFn: () => another.promise })
    .then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
  try {
    view.older.resolve(page([OLDER]));
    expect(await screen.findByText("[UNIT_TEST] 過去の返信")).toBeDefined();
    expect(view.client.getQueryState(anotherKey)?.fetchStatus).toBe("fetching");
  } finally {
    another.resolve("test response");
    await expect(running).resolves.toEqual({ value: "test response" });
  }
});

it.each([401, 403, 404, 500])(
  "#436 2-8 AC-3・AC-5 FE-16: 通常の取得が %s なら遅れた古い返信を書かない",
  async (status) => {
    const view = setup();
    await start(view);
    const denied = apiErrorResponse(
      status,
      status === 404 ? "NOT_FOUND" : "TEST_ERROR",
      "[UNIT_TEST] 返信の取得失敗",
    );
    view.pollWith(() => denied.clone());
    await act(view.refetch);
    // #505 C-240-5: 拒否（403・404）では、スレッドの問い合わせごと捨てる
    const isDenial = status === 403 || status === 404;
    const expected = isDenial ? undefined : "error";
    expect(view.client.getQueryState(key)?.status).toBe(expected);
    await act(async () => view.older.resolve(page([OLDER], "next")));
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(view.client.getQueryState(key)?.status).toBe(expected);
    expect(screen.queryByText("[UNIT_TEST] 過去の返信")).toBeNull();
    expect(screen.queryByRole("button", BUTTON)).toBeNull();
    if (isDenial)
      expect(screen.getByText("スレッドが見つかりません")).toBeDefined();
    if (status === 500) {
      expect(
        await screen.findByText(/最新の状態を確かめられないため/),
      ).toBeDefined();
      view.pollWith(() => page([]));
      await act(view.refetch);
      await view.user.click(await screen.findByRole("button", BUTTON));
      expect(await screen.findByText("[UNIT_TEST] 過去の返信")).toBeDefined();
    } else {
      expect(screen.queryByText(/最新の状態を確かめられないため/)).toBeNull();
    }
  },
);

it.each(["missing", "noCursor", "signedOut", "denied", "serverError"] as const)(
  "#436 2-8 AC-3・AC-5 FE-16: 開始時の状態が %s なら古いページを要求しない",
  async (condition) => {
    const client = newClient(condition !== "signedOut");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    if (condition !== "missing") {
      client.setQueryData<ThreadRepliesData>(key, {
        parent: PARENT,
        replies: [LATEST],
        olderCursor: condition === "noCursor" ? null : "older",
        joined: true,
        roomWritable: true,
        replyBlockedReason: null,
        caseId: null,
        caseRoom: false,
      });
    }
    if (condition === "denied" || condition === "serverError") {
      const error = {
        status: condition === "denied" ? 403 : 500,
        message: "[UNIT_TEST] 先に起きた失敗",
      };
      await expect(
        client.fetchQuery({
          queryKey: key,
          queryFn: () => Promise.reject(error),
        }),
      ).rejects.toBe(error);
    }
    let requests = 0;
    server.use(
      http.get("/api/messages/:messageId/replies", () => {
        requests++;
        return page([OLDER]);
      }),
    );
    const { result } = renderHook(() => useLoadOlderReplies(PARENT.id), {
      wrapper,
    });
    await act(async () => expect(await result.current.load()).toBe(false));
    expect(requests).toBe(0);
    if (condition === "serverError") {
      await waitFor(() =>
        expect(result.current.errorMessage).toMatch(
          /最新の状態を確かめられないため/,
        ),
      );
    } else {
      expect(result.current.errorMessage).toBeUndefined();
      expect(client.getMutationCache().getAll().at(-1)?.state.error).toBeNull();
    }
  },
);

it.each([
  { status: 401, code: "UNAUTHENTICATED" },
  { status: 409, code: "SESSION_USER_MISMATCH" },
])(
  "#436 2-8 AC-3・AC-5 FE-21: 古い側の $code では通常のクエリを取り直さない",
  async ({ status, code }) => {
    const view = setup();
    await start(view);
    await act(async () =>
      view.older.resolve(
        apiErrorResponse(status, code, "[UNIT_TEST] セッションの変更"),
      ),
    );
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(view.pollCount()).toBe(0);
    expect(screen.queryByText(/以前の返信を読み込めませんでした/)).toBeNull();
    expect(view.client.getQueryData(key)).toMatchObject({
      olderCursor: "older",
    });
  },
);

it("#436 2-8 AC-3・AC-5 FE-15: 見えなくなって破棄したスレッドの問い合わせを復活させない", async () => {
  const client = newClient();
  client.setQueryData<ThreadRepliesData>(key, {
    parent: PARENT,
    replies: [LATEST],
    olderCursor: "older",
    joined: true,
    roomWritable: true,
    replyBlockedReason: null,
    caseId: null,
    caseRoom: false,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const received = deferred<void>();
  const pending = deferred<Response>();
  server.use(
    http.get("/api/messages/:messageId/replies", () => {
      received.resolve();
      return pending.promise;
    }),
  );
  const { result } = renderHook(() => useLoadOlderReplies(PARENT.id), {
    wrapper,
  });
  let loading: Promise<boolean> | undefined;
  act(() => {
    loading = result.current.load();
  });
  await received.promise;
  client.removeQueries({ queryKey: key, exact: true });
  await act(async () => {
    pending.resolve(page([OLDER]));
    expect(await loading).toBe(false);
  });
  expect(client.getQueryData(key)).toBeUndefined();
});

it("#436 2-8 AC-3・AC-5 FE-15: 利用者が替わった後に古い返信を書かない", async () => {
  const view = setup();
  await start(view);
  act(() => {
    view.client.setQueryData(authKeys.session, {
      user: {
        id: "01JTEST43600000000000000A2",
        displayName: "testuser_436b",
        loginId: "testuser_436b",
      },
      permissions: [],
      mustChangePassword: false,
      reauthenticatedAt: null,
    });
  });
  await act(async () => view.older.resolve(page([OLDER])));
  await waitFor(() => expect(view.client.isMutating()).toBe(0));
  expect(screen.queryByText("[UNIT_TEST] 過去の返信")).toBeNull();
  expect(view.client.getQueryData(key)).toMatchObject({ olderCursor: "older" });
});

it("#436 2-8 AC-3・AC-5 FE-15: 利用者が替わったあとに届いた拒否で、通常の取得を始めない", async () => {
  const view = setup();
  await start(view);
  view.client.removeQueries({ queryKey: authKeys.session, exact: true });
  await act(async () =>
    view.older.resolve(
      apiErrorResponse(403, "TEST_ERROR", "[UNIT_TEST] 前の利用者の拒否"),
    ),
  );
  await waitFor(() => expect(view.client.isMutating()).toBe(0));
  expect(view.client.getMutationCache().getAll().at(-1)?.state.data).toBe(
    false,
  );
  expect(view.pollCount()).toBe(0);
  expect(screen.queryByText(/以前の返信を読み込めませんでした/)).toBeNull();
});

it("#436 2-8 AC-3 FE-15: 同じ読み込みが進行中なら要求を重ねない", async () => {
  const client = newClient();
  client.setQueryData<ThreadRepliesData>(key, {
    parent: PARENT,
    replies: [LATEST],
    olderCursor: "older",
    joined: true,
    roomWritable: true,
    replyBlockedReason: null,
    caseId: null,
    caseRoom: false,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const pending = deferred<Response>();
  let requests = 0;
  server.use(
    http.get("/api/messages/:messageId/replies", () => {
      requests++;
      return pending.promise;
    }),
  );
  const { result } = renderHook(() => useLoadOlderReplies(PARENT.id), {
    wrapper,
  });
  try {
    let attempts: Promise<boolean>[] = [];
    act(() => {
      attempts = [result.current.load(), result.current.load()];
    });
    await waitFor(() => expect(requests).toBe(1));
    await act(async () => {
      pending.resolve(page([OLDER]));
      expect(await Promise.all(attempts)).toEqual([true, true]);
    });
    expect(requests).toBe(1);
  } finally {
    pending.resolve(page([OLDER]));
  }
});

it.each([403, 404])(
  "#505 C-240-5・#436 2-8 AC-5 FE-21: 古い側の %s は取り直しを待たずに親と返信を捨てる",
  async (status) => {
    const view = setup();
    await start(view);
    view.older.resolve(
      apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST] 古い返信の取得失敗"),
    );
    expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
    await waitFor(() =>
      expect(view.client.getMutationCache().getAll().at(-1)?.state.data).toBe(
        false,
      ),
    );
    expect(view.pollCount()).toBe(0);
    expect(view.client.getQueryState(key)).toBeUndefined();
    expect(screen.queryByText(PARENT.body ?? "")).toBeNull();
    expect(screen.queryByText(LATEST.body ?? "")).toBeNull();
    expect(screen.queryByText(/以前の返信を読み込めませんでした/)).toBeNull();
  },
);

it("#505 C-240-5・#436 2-8 AC-5 FE-21: 古い側の一時的な失敗は、再試行できる", async () => {
  const view = setup();
  await start(view);
  view.older.resolve(
    apiErrorResponse(500, "TEST_ERROR", "[UNIT_TEST] 古い側の一時的な失敗"),
  );
  expect(
    await screen.findByText(/以前の返信を読み込めませんでした/),
  ).toBeDefined();
  expect(view.pollCount()).toBe(0);
  expect(screen.queryByText("[UNIT_TEST] 過去の返信")).toBeNull();
  await view.user.click(await screen.findByRole("button", BUTTON));
  expect(await screen.findByText("[UNIT_TEST] 過去の返信")).toBeDefined();
});

it("#436 2-8 AC-3 FE-20: 古い側の一時的な失敗は通常の問い合わせを取り直さない", async () => {
  const view = setup();
  await start(view);
  view.older.resolve(
    apiErrorResponse(500, "TEST_ERROR", "[UNIT_TEST] 一時的な失敗"),
  );
  expect(
    await screen.findByText(/以前の返信を読み込めませんでした/),
  ).toBeDefined();
  expect(view.pollCount()).toBe(0);
  expect(view.client.getQueryState(key)?.status).toBe("success");
});

it("#505 C-240-5・#436 2-8 AC-5 FE-21: 古い側の拒否では対象スレッドだけを捨て、ほかの問い合わせに触れない", async () => {
  const view = setup();
  await start(view);
  let unrelatedReads = 0;
  const anotherKey = [...key, "test-unrelated"];
  await view.client.fetchQuery({
    queryKey: anotherKey,
    queryFn: () => Promise.resolve(++unrelatedReads),
  });
  await act(async () =>
    view.older.resolve(
      apiErrorResponse(403, "TEST_ERROR", "[UNIT_TEST] 古い側の拒否"),
    ),
  );
  await waitFor(() => expect(view.client.isMutating()).toBe(0));
  expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
  expect(screen.queryByText(/以前の返信を読み込めませんでした/)).toBeNull();
  expect(view.client.getQueryState(key)).toBeUndefined();
  expect(view.client.getQueryData(anotherKey)).toBe(1);
  expect(view.pollCount()).toBe(0);
  expect(unrelatedReads).toBe(1);
});

it("#450 AC-3: セッションが替わったら、古い返信の応答で進行中の新着取得を取り消さない", async () => {
  const view = setup();
  const receivingLatest = deferred<void>();
  const latestResponse = deferred<Response>();
  view.pollWith(() => {
    receivingLatest.resolve();
    return latestResponse.promise;
  });

  try {
    await start(view);
    const fetchingLatest = view.refetch();
    await receivingLatest.promise;
    view.client.removeQueries({ queryKey: authKeys.session, exact: true });
    await act(async () => view.older.resolve(page([OLDER])));
    await waitFor(() =>
      expect(view.client.getMutationCache().getAll().at(-1)?.state.data).toBe(
        false,
      ),
    );
    latestResponse.resolve(page([NEWEST]));
    await act(() => fetchingLatest);
    expect(await screen.findByText("[UNIT_TEST] 別の人の新着")).toBeDefined();
    expect(screen.queryByText("[UNIT_TEST] 過去の返信")).toBeNull();
  } finally {
    view.older.resolve(page([OLDER]));
    latestResponse.resolve(page([NEWEST]));
  }
});

it("#450 AC-3: スレッドの切り替えで前の手動取得を止め、次のスレッドの応答だけを反映する", async () => {
  const other = message(2);
  const otherKey = ["messages", "thread", other.id];
  const client = newClient();
  const thread: ThreadRepliesData = {
    parent: PARENT,
    replies: [LATEST],
    olderCursor: "older",
    joined: true,
    roomWritable: true,
    replyBlockedReason: null,
    caseId: null,
    caseRoom: false,
  };
  client.setQueryData(key, thread);
  client.setQueryData(otherKey, { ...thread, parent: other, replies: [] });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const firstResponse = deferred<Response>();
  const nextResponse = deferred<Response>();
  const requests: string[] = [];
  const otherReply = reply(other, 8);
  const abort = vi.spyOn(XMLHttpRequest.prototype, "abort");
  server.use(
    http.get("/api/messages/:messageId/replies", ({ params }) => {
      const id = String(params.messageId);
      requests.push(id);
      return id === PARENT.id ? firstResponse.promise : nextResponse.promise;
    }),
  );
  const { result, rerender } = renderHook(
    ({ parentId }) => useLoadOlderReplies(parentId),
    { wrapper, initialProps: { parentId: PARENT.id } },
  );

  try {
    let firstLoad: Promise<boolean> | undefined;
    act(() => {
      firstLoad = result.current.load();
    });
    await waitFor(() => expect(requests).toEqual([PARENT.id]));
    rerender({ parentId: other.id });
    expect(abort).toHaveBeenCalledTimes(1);
    let nextLoad: Promise<boolean> | undefined;
    act(() => {
      nextLoad = result.current.load();
    });
    await waitFor(() => expect(requests).toEqual([PARENT.id, other.id]));
    await act(async () => {
      firstResponse.resolve(page([OLDER]));
      expect(await firstLoad).toBe(false);
    });
    let repeatedLoad: Promise<boolean> | undefined;
    act(() => {
      repeatedLoad = result.current.load();
    });
    await act(async () => {
      nextResponse.resolve(page([otherReply]));
      expect(await Promise.all([nextLoad, repeatedLoad])).toEqual([true, true]);
    });
    expect(requests).toEqual([PARENT.id, other.id]);
    expect(client.getQueryData(key)).toMatchObject({ replies: [LATEST] });
    expect(client.getQueryData(otherKey)).toMatchObject({
      replies: [otherReply],
    });
  } finally {
    firstResponse.resolve(page([OLDER]));
    nextResponse.resolve(page([otherReply]));
    abort.mockRestore();
  }
});

it("#450 AC-3: 案件のスレッドで拒否を確かめ直す間にセッションが替わったら、古い要求の再試行を案内しない", async () => {
  const client = newClient();
  // 確かめ直しをするのは案件のスレッドだけ（案件以外は、拒否ですぐ捨てる。#505 C-240-5）
  const cached: ThreadRepliesData = {
    parent: PARENT,
    replies: [LATEST],
    olderCursor: "older",
    joined: true,
    roomWritable: true,
    replyBlockedReason: null,
    caseId: "01JTESTCASE000000000000450",
    caseRoom: true,
  };
  const current = { ...cached, replies: [LATEST, NEWEST] };
  const receivingVerification = deferred<void>();
  const verification = deferred<ThreadRepliesData>();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  server.use(
    http.get(`/api/messages/${PARENT.id}/replies`, () =>
      apiErrorResponse(403, "TEST_ERROR", "[UNIT_TEST] 閲覧不可"),
    ),
  );
  const { result } = renderHook(
    () => {
      useQuery({
        queryKey: key,
        initialData: cached,
        staleTime: Infinity,
        queryFn: () => {
          receivingVerification.resolve();
          return verification.promise;
        },
      });
      return useLoadOlderReplies(PARENT.id);
    },
    { wrapper },
  );

  try {
    let loading: Promise<boolean> | undefined;
    act(() => {
      loading = result.current.load();
    });
    await receivingVerification.promise;
    await act(async () => {
      client.removeQueries({ queryKey: authKeys.session, exact: true });
      verification.resolve(current);
      expect(await loading).toBe(false);
    });
    expect(client.getQueryData(key)).toEqual(current);
    expect(result.current.errorMessage).toBeUndefined();
  } finally {
    verification.resolve(current);
  }
});
