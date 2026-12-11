import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, render, renderHook, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../test/search-handlers";
import {
  changeRequestKeys,
  emergencyDeletionDetailKeys,
  messageKeys,
} from "../api/query-keys";
import {
  discardOnListDenial,
  forgetListRows,
  forgetRoomMessages,
  useCachedListData,
  useRoomReadDenial,
} from "./forget-room-content";

const ROOM = "testuser_505_room";
const OTHER = "testuser_505_other_room";
const POST = "testuser_505_post";
const OPEN = "testuser_505_open";
const FOREIGN = "testuser_505_foreign";
const PAGE_KEY = ["testuser_505_list"] as const;
const FIRST = { roomId: ROOM, body: "[UNIT_TEST] 拒否された行" };
const SECOND = { roomId: OTHER, body: "[UNIT_TEST] 閲覧できる行" };
const DATA = {
  pages: [{ items: [FIRST, SECOND], nextCursor: null }],
  pageParams: [undefined],
};
const denial = { status: 403, message: "[UNIT_TEST] 拒否" };

function wrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
}

it("#505 C-240-5: 対象の部屋と開いたスレッドを取り消して捨て、別の部屋は残す", async () => {
  const client = new QueryClient();
  const affected = [
    messageKeys.mentionCandidates(ROOM, "testuser_"),
    changeRequestKeys.marks(ROOM),
    changeRequestKeys.detailOpen(ROOM, POST, 1),
    emergencyDeletionDetailKeys.detailOpen(ROOM, POST, 1),
    messageKeys.thread(POST),
  ];
  for (const key of affected)
    client.setQueryData(key, { text: "[UNIT_TEST] 対象" });
  const foreignThread = { parent: { roomId: OTHER } };
  client.setQueryData(messageKeys.thread(FOREIGN), foreignThread);
  client.setQueryData(messageKeys.room(OTHER), [{ id: FOREIGN }]);
  client.setQueryData(messageKeys.room(ROOM), [{ id: POST }]);

  const held = deferred();
  const started = deferred();
  const late = client.fetchQuery({
    queryKey: messageKeys.thread(OPEN),
    queryFn: async () => {
      started.release();
      await held.promise;
      return { parent: { roomId: ROOM } };
    },
  });
  const rejected = expect(late).rejects.toMatchObject({ name: "Error" });
  await started.promise;
  try {
    forgetRoomMessages(client, ROOM, FOREIGN);
    for (const key of [...affected, messageKeys.room(ROOM)])
      expect(client.getQueryState(key)).toBeUndefined();
    expect(client.getQueryState(messageKeys.thread(OPEN))).toBeDefined();
    expect(client.getQueryData(messageKeys.thread(FOREIGN))).toEqual(
      foreignThread,
    );
    expect(client.getQueryData(messageKeys.room(OTHER))).toEqual([
      { id: FOREIGN },
    ]);
    forgetRoomMessages(client, ROOM, OPEN);
    await rejected;
    held.release();
    expect(client.getQueryState(messageKeys.thread(OPEN))).toBeUndefined();
  } finally {
    held.release();
    client.clear();
  }
});

it("#505 C-240-5: 拒否された一覧の行だけを取り除き、エラーを維持する", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  try {
    client.setQueryData(PAGE_KEY, DATA, { updatedAt: 1000 });
    const error = new Error("[UNIT_TEST] 一時的な失敗");
    await expect(
      client.fetchQuery({
        queryKey: PAGE_KEY,
        queryFn: () => Promise.reject(error),
      }),
    ).rejects.toBe(error);
    const { result } = renderHook(() => useCachedListData(PAGE_KEY), {
      wrapper: wrapper(client),
    });
    expect(result.current).toEqual(DATA);
    act(() =>
      forgetListRows<typeof FIRST, (typeof DATA.pages)[number]>(
        client,
        PAGE_KEY,
        (item) => item.roomId === ROOM,
      ),
    );
    expect(result.current).toEqual({
      ...DATA,
      pages: [{ items: [SECOND], nextCursor: null }],
    });
    expect(client.getQueryState(PAGE_KEY)).toMatchObject({
      status: "error",
      error,
      dataUpdatedAt: 1000,
    });
  } finally {
    client.clear();
  }
});

it.each([403, 404, 500])(
  "#505 C-240-5: 一覧の取得が %s で失敗したときは拒否だけが全ページを捨てる",
  async (status) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    try {
      client.setQueryData(PAGE_KEY, DATA, { updatedAt: 1000 });
      const error = { ...denial, status };
      const retrieval = client.fetchQuery({
        queryKey: PAGE_KEY,
        queryFn: ({ signal }) =>
          discardOnListDenial(client, PAGE_KEY, signal, () =>
            Promise.reject(error),
          ),
      });
      await expect(retrieval).rejects.toBeDefined();
      expect(client.getQueryState(PAGE_KEY)).toMatchObject({
        status: "error",
        error,
      });
      expect(client.getQueryData(PAGE_KEY)).toEqual(
        status === 500 ? DATA : undefined,
      );
    } finally {
      client.clear();
    }
  },
);

it("#505 C-240-5・7: 閲覧済みの部屋だけで本文または詳細の拒否を同期で知らせる", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const detail = ["details", ROOM] as const;
  const messages = messageKeys.room(ROOM);
  const notices: string[] = [];
  const { result, unmount } = renderHook(
    () => useRoomReadDenial(detail, ROOM, () => notices.push("拒否")),
    { wrapper: wrapper(client) },
  );
  const fail = (queryKey: readonly string[], error: unknown) =>
    act(async () => {
      await expect(
        client.fetchQuery({ queryKey, queryFn: () => Promise.reject(error) }),
      ).rejects.toBe(error);
    });
  try {
    await fail(detail, denial);
    expect(result.current).toBeNull();
    expect(notices).toEqual([]);
    act(() => client.setQueryData(detail, { roomId: ROOM }));
    await fail(messages, { status: 500, message: "[UNIT_TEST] 一時的な失敗" });
    expect(result.current).toBeNull();
    await fail(messages, denial);
    expect(result.current).toBe(denial);
    expect(notices).toEqual(["拒否"]);
    act(() => client.setQueryData(messages, []));
    const missing = { status: 404, message: "[UNIT_TEST] 見つかりません" };
    await fail(detail, missing);
    expect(result.current).toBe(missing);
    expect(notices).toEqual(["拒否", "拒否"]);
  } finally {
    unmount();
    client.clear();
  }
});

it("#505 C-240-5: 一覧に無くても、開いている同じ部屋のスレッドは捨て、ほかの部屋の進行中の取得は中止しない", async () => {
  const client = new QueryClient();
  client.setQueryData(messageKeys.thread(OPEN), { parent: { roomId: ROOM } });
  const held = deferred();
  const other = client.fetchQuery({
    queryKey: messageKeys.room(OTHER),
    queryFn: async () => {
      await held.promise;
      return [];
    },
  });
  const settled = expect(other).resolves.toEqual([]);
  try {
    forgetRoomMessages(client, ROOM, OPEN);
    expect(client.getQueryState(messageKeys.thread(OPEN))).toBeUndefined();
    held.release();
    await settled;
  } finally {
    held.release();
    client.clear();
  }
});

it("#505 C-240-5: 取得済みの一覧が無ければ行の除去は何もせず、一覧の破棄は表示にも反映する", () => {
  const client = new QueryClient();
  try {
    expect(() => forgetListRows(client, PAGE_KEY, () => true)).not.toThrow();
    expect(client.getQueryState(PAGE_KEY)).toBeUndefined();
    client.setQueryData(PAGE_KEY, DATA);
    const { result } = renderHook(() => useCachedListData(PAGE_KEY), {
      wrapper: wrapper(client),
    });
    expect(result.current).toEqual(DATA);
    act(() => client.removeQueries({ queryKey: PAGE_KEY, exact: true }));
    expect(result.current).toBeUndefined();
  } finally {
    client.clear();
  }
});

function ListReader() {
  useQuery({
    queryKey: PAGE_KEY,
    queryFn: () => new Promise<typeof DATA>(() => undefined),
    staleTime: Infinity,
  });
  const data = useCachedListData(PAGE_KEY);
  return createElement("p", null, data === undefined ? "中身なし" : "中身あり");
}

it("#520 AC-1・AC-3: 一覧を捨てた後の描画で問い合わせが作り直されても、描画の途中に別の部品の状態を変えない", () => {
  const client = new QueryClient();
  const consoleError = vi.spyOn(console, "error");
  try {
    client.setQueryData(PAGE_KEY, DATA);
    // サイドバーと一覧の画面のように、同じ一覧を読む部品が2つある
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ListReader),
        createElement(ListReader),
      ),
    );
    expect(screen.getAllByText("中身あり")).toHaveLength(2);
    act(() => client.removeQueries({ queryKey: PAGE_KEY, exact: true }));
    expect(screen.getAllByText("中身なし")).toHaveLength(2);
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
    client.clear();
  }
});

const CHANGED = { ...DATA, pages: [{ items: [SECOND], nextCursor: null }] };

// React はこの警告を、描画している部品の名前ごとに1回しか出さない。前のテストと別の名前にして、単独でも続けてでも捕まえる。
function LateListReader() {
  return ListReader();
}

function GrowingReaders() {
  const data = useCachedListData(PAGE_KEY);
  return createElement(
    "div",
    null,
    createElement(ListReader),
    data === CHANGED ? createElement(LateListReader) : null,
  );
}

it("#520 AC-1・AC-3: 一覧が変わる描画で同じ一覧を読む部品が増えても、描画の途中に別の部品の状態を変えない", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { structuralSharing: false } },
  });
  const consoleError = vi.spyOn(console, "error");
  try {
    client.setQueryData(PAGE_KEY, DATA);
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(GrowingReaders),
      ),
    );
    expect(screen.getAllByText("中身あり")).toHaveLength(1);
    act(() => {
      client.setQueryData(PAGE_KEY, CHANGED);
    });
    expect(screen.getAllByText("中身あり")).toHaveLength(2);
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
    client.clear();
  }
});
