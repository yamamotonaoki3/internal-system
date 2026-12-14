// #201 AC-3・AC-4: useRoomMessages(roomId) — 2秒ごとの「最後のID以降」のポーリング。API は MSW、時間は vi の fake timers で進める。
// 契約（実装前の仮置き）：戻り値は TanStack Query の結果。data は ID昇順のメッセージの配列。
//   初回は最新50件（after なし）、以降は末尾のID（after）。hasMore が真の間は待たずに続けて取る。
//   401・403・404 の失敗のあとは次の間隔で要求しない。一時的な失敗では一覧を捨て、次の間隔で最新から取り直す。
//   タブが非表示の間は取らず、表示に戻ったら取り直す。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROOM_ID,
  apiErrorResponse,
  message,
  respondMessages,
} from "../../../test/message-handlers";
import { deferred } from "../../../test/search-handlers";
import { server } from "../../../test/server";
import { messageKeys } from "../api/query-keys";
import { useRoomMessages } from "./useRoomMessages";

function setup(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
  options?: { keepLoadedOnFailure?: boolean },
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {
    ...renderHook(() => useRoomMessages(ROOM_ID, options), { wrapper }),
    client,
  };
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const dataIds = (data: { id: string }[] | undefined) =>
  (data ?? []).map((m) => m.id);
const ids = (...numbers: number[]) => numbers.map((n) => message(n).id);

it.each([false, true])(
  "#505 レビュー6: 部屋の切り替えで実行中の取得を中止し、新しい部屋を最新から取得する（after: %s）",
  async (after) => {
    const otherRoom = "01JTESTROOM00000000000R002";
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const held = deferred();
    const calls: Array<{
      room: string;
      after: string | null;
      signal: AbortSignal;
    }> = [];
    server.use(
      http.get("/api/rooms/:roomId/messages", async ({ params, request }) => {
        const room = String(params.roomId);
        const cursor = new URL(request.url).searchParams.get("after");
        calls.push({ room, after: cursor, signal: request.signal });
        if (room === ROOM_ID && (cursor !== null || !after)) await held.promise;
        return HttpResponse.json({
          items: [message(room === ROOM_ID ? 1 : 2, { roomId: room })],
          nextCursor: null,
          hasMore: false,
        });
      }),
    );
    const { result, rerender } = renderHook(
      ({ room }) => useRoomMessages(room),
      {
        wrapper,
        initialProps: { room: ROOM_ID },
      },
    );
    try {
      if (after) {
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        await advance(2500);
      }
      const index = after ? 1 : 0;
      await waitFor(() => expect(calls[index]?.room).toBe(ROOM_ID));
      expect(calls[index]?.after).toBe(after ? message(1).id : null);
      rerender({ room: otherRoom });
      await waitFor(() => expect(calls[index]?.signal.aborted).toBe(true));
      await waitFor(() =>
        expect(result.current.data?.[0]?.roomId).toBe(otherRoom),
      );
      expect(calls.at(-1)).toMatchObject({ room: otherRoom, after: null });
    } finally {
      held.release();
    }
  },
);

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  setVisibility("visible");
  vi.useRealTimers();
});

describe("#201 AC-4 2秒ごとの取得", () => {
  it("#201 AC-4: 初回は最新の一覧（after なし）を昇順で取り、2秒ごとに末尾のIDを after にして新着だけを取り足す", async () => {
    const state = respondMessages([message(1), message(2)]);
    const { result } = setup();
    await waitFor(() =>
      expect(dataIds(result.current.data)).toEqual(ids(1, 2)),
    );
    expect(state.requests[0]?.searchParams.has("after")).toBe(false);

    // 2秒たつまでは取りに行かない
    const before = state.requests.length;
    await advance(1000);
    expect(state.requests).toHaveLength(before);

    await advance(1500);
    expect(state.requests.at(-1)?.searchParams.get("after")).toBe(ids(2)[0]);
    state.messages.push(message(3)); // 別の利用者の投稿
    await advance(2000);
    await waitFor(() =>
      expect(dataIds(result.current.data)).toEqual(ids(1, 2, 3)),
    );
    await advance(2000);
    expect(state.requests.at(-1)?.searchParams.get("after")).toBe(ids(3)[0]);
    expect(dataIds(result.current.data)).toEqual(ids(1, 2, 3));
  });

  it("#201 AC-3: hasMore が真の間は、2秒待たずに続けて取り、全件を取りこぼさない", async () => {
    const state = respondMessages([message(1)], { afterPageSize: 2 });
    const { result } = setup();
    await waitFor(() => expect(dataIds(result.current.data)).toEqual(ids(1)));
    state.messages.push(message(2), message(3), message(4), message(5));
    const before = state.requests.length;
    await advance(2000);
    await waitFor(() =>
      expect(dataIds(result.current.data)).toEqual(ids(1, 2, 3, 4, 5)),
    );
    expect(
      state.requests.slice(before).map((u) => u.searchParams.get("after")),
    ).toEqual([ids(1)[0], ids(3)[0]]);
  });

  it("#201 AC-4: 取得済みのメッセージが応答にまた含まれても、重複せずID昇順のまま", async () => {
    let call = 0;
    server.use(
      http.get("/api/rooms/:roomId/messages", () => {
        call += 1;
        return call === 1
          ? HttpResponse.json({
              items: [message(2), message(1)],
              nextCursor: null,
              hasMore: false,
            })
          : HttpResponse.json({
              items: [message(1), message(2), message(3)],
              nextCursor: null,
              hasMore: false,
            });
      }),
    );
    const { result } = setup();
    await waitFor(() =>
      expect(dataIds(result.current.data)).toEqual(ids(1, 2)),
    );
    await advance(2000);
    await waitFor(() =>
      expect(dataIds(result.current.data)).toEqual(ids(1, 2, 3)),
    );
  });
});

describe("#201 AC-4 失敗したとき", () => {
  it.each([401, 403, 404])(
    "#201 AC-4: %i を受けたら、取得済みの一覧は残し、それ以降は要求しない",
    async (status) => {
      const state = respondMessages([message(1), message(2)]);
      const { result } = setup();
      await waitFor(() =>
        expect(dataIds(result.current.data)).toEqual(ids(1, 2)),
      );
      server.use(
        http.get("/api/rooms/:roomId/messages", () => {
          state.requests.push(new URL("http://localhost/failed"));
          return apiErrorResponse(status, "ANY");
        }),
      );
      await advance(2500);
      await waitFor(() => expect(result.current.isError).toBe(true));
      const stopped = state.requests.length;
      await advance(8000);
      expect(state.requests).toHaveLength(stopped);
      expect(dataIds(result.current.data)).toEqual(ids(1, 2));
    },
  );

  it("#505 C-240-2: 500 のときは取得済みの一覧を捨ててエラーを保ち、次の間隔で最新から取り直す", async () => {
    const state = respondMessages([message(1), message(2)]);
    const { result, client } = setup();
    await waitFor(() =>
      expect(dataIds(result.current.data)).toEqual(ids(1, 2)),
    );
    let failing = true;
    server.use(
      http.get("/api/rooms/:roomId/messages", ({ request }) => {
        state.requests.push(new URL(request.url));
        return failing
          ? apiErrorResponse(500, "INTERNAL")
          : HttpResponse.json({
              items: [message(3)],
              nextCursor: null,
              hasMore: false,
            });
      }),
    );
    await advance(2500);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(client.getQueryData(messageKeys.room(ROOM_ID))).toBeUndefined();
    failing = false;
    await advance(2500);
    await waitFor(() => expect(dataIds(result.current.data)).toEqual(ids(3)));
    expect(state.requests.at(-1)?.searchParams.has("after")).toBe(false);
    expect(result.current.isError).toBe(false);
  });

  it("#505 C-240-2（AC-3）: 案件の部屋は定期取得の 500 でも取得済みの一覧を残す", async () => {
    respondMessages([message(1)]);
    const { result, client } = setup(undefined, { keepLoadedOnFailure: true });
    await waitFor(() => expect(dataIds(result.current.data)).toEqual(ids(1)));
    server.use(
      http.get("/api/rooms/:roomId/messages", () =>
        apiErrorResponse(500, "INTERNAL"),
      ),
    );
    await advance(2500);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(dataIds(result.current.data)).toEqual(ids(1));
    expect(client.getQueryData(messageKeys.room(ROOM_ID))).toEqual([
      message(1),
    ]);
  });

  it("#505 C-240-2: 失敗通知から直ちに取り直しても最新から始まり、取り消しと後着で旧行が戻らない", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const key = messageKeys.room(ROOM_ID);
    const filter = { queryKey: key, exact: true };
    const recovery = deferred();
    const afters: (string | null)[] = [];
    server.use(
      http.get("/api/rooms/:roomId/messages", async ({ request }) => {
        afters.push(new URL(request.url).searchParams.get("after"));
        if (afters.length === 2) return apiErrorResponse(500, "INTERNAL");
        const item =
          afters.length === 1
            ? message(1)
            : afters.length === 3
              ? message(2)
              : message(3);
        if (afters.length === 3) await recovery.promise;
        return HttpResponse.json({
          items: [item],
          nextCursor: null,
          hasMore: false,
        });
      }),
    );
    let requested = false;
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        requested ||
        event.type !== "updated" ||
        event.action.type !== "setState" ||
        event.action.state.status !== "error" ||
        event.query !== client.getQueryCache().find(filter)
      )
        return;
      requested = true;
      void client.refetchQueries(filter, { cancelRefetch: false });
    });
    try {
      const { result } = setup(client);
      await waitFor(() => expect(dataIds(result.current.data)).toEqual(ids(1)));
      await advance(2500);
      await waitFor(() => expect(afters).toEqual([null, ids(1)[0], null]));
      expect(client.getQueryData(key)).toBeUndefined();

      await act(() => client.cancelQueries(filter));
      expect(client.getQueryData(key)).toBeUndefined();
      await act(() => client.refetchQueries(filter, { cancelRefetch: false }));
      recovery.release();
      await advance(100);

      expect(afters).toEqual([null, ids(1)[0], null, null]);
      expect(dataIds(result.current.data)).toEqual(ids(3));
    } finally {
      recovery.release();
      unsubscribe();
    }
  });
});

describe("#201 AC-4 タブが非表示のとき", () => {
  it("#201 AC-4（U-3）: 非表示の間は取りに行かず、表示に戻ったら取り直して新着を得る", async () => {
    const state = respondMessages([message(1)]);
    const { result } = setup();
    await waitFor(() => expect(dataIds(result.current.data)).toEqual(ids(1)));
    setVisibility("hidden");
    const hiddenAt = state.requests.length;
    await advance(8000);
    expect(state.requests).toHaveLength(hiddenAt);

    state.messages.push(message(2));
    setVisibility("visible");
    await waitFor(() =>
      expect(dataIds(result.current.data)).toEqual(ids(1, 2)),
    );
  });
});

describe("#500: アーカイブの印を受け取る側がないとき", () => {
  it("#500 AC-1: 最新の一覧でも続きの取得でも、失敗にせず一覧を返す", async () => {
    const state = respondMessages([message(1)]);
    state.archived = true;
    const { result } = setup();
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    state.messages.push(message(2));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    await waitFor(() => expect(result.current.data).toHaveLength(2));
    expect(result.current.isError).toBe(false);
  });
});
