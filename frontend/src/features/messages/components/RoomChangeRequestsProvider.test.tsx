import { QueryClientProvider, type QueryKey } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { message, ROOM_ID } from "../../../test/message-handlers";
import { newClient, SELF } from "../../../test/thread-harness";
import { fetchRoomChangeRequestMarks } from "../api/change-request-api";
import { changeRequestKeys, messageKeys } from "../api/query-keys";
import {
  confirmChangeRequestTargetDeleted,
  type ChangeRequestSurface,
  type Marks,
} from "../hooks/change-request-detail-store";
import { useRoomChangeRequestContext } from "../hooks/useRoomChangeRequests";
import {
  ChangeRequestMarksNotice,
  RoomChangeRequestsProvider,
} from "./RoomChangeRequestsProvider";

vi.mock("../api/change-request-api", () => ({
  fetchRoomChangeRequestMarks: vi.fn(),
}));

const parent = message(481).id;
const another = message(482).id;
const thread = `thread:${parent}` as const;
const otherRoom = "01JTESTROOM00000000000R002";
const marksKey = changeRequestKeys.marks(ROOM_ID);
const roomKey = messageKeys.room(ROOM_ID);
const replyKey = messageKeys.thread(parent);
const marksPage = {
  items: [parent, another].map((messageId) => ({
    messageId,
    kind: "edit" as const,
  })),
  nextCursor: null,
};

beforeEach(() => {
  vi.mocked(fetchRoomChangeRequestMarks)
    .mockReset()
    .mockResolvedValue(marksPage);
});

function mount(
  client = newClient(),
  viewer: { id: string | undefined } = SELF,
) {
  let params = { roomId: ROOM_ID, selfId: viewer.id, parentMessageId: parent };
  const { result, rerender } = renderHook(useRoomChangeRequestContext, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <RoomChangeRequestsProvider {...params}>
          <ChangeRequestMarksNotice />
          {children}
        </RoomChangeRequestsProvider>
      </QueryClientProvider>
    ),
  });
  function current() {
    const context = result.current;
    if (context === null) throw new Error("部屋の要約を取得する枠が必要です");
    return context;
  }
  async function ready() {
    const initial = client
      .getQueryCache()
      .find({ queryKey: marksKey, exact: true })?.promise;
    if (initial === undefined) throw new Error("要約の取得が必要です");
    await act(() => initial);
  }
  function open(
    surface: ChangeRequestSurface,
    messageId: string,
    hasResponse = true,
  ) {
    const { store } = current();
    store.open(surface, messageId, ["edit"]);
    const detail = store.current(surface, messageId);
    if (detail === undefined) throw new Error("開いた詳細が必要です");
    if (hasResponse) client.setQueryData(detail.key, []);
    return detail;
  }
  function fail(queryKey: QueryKey, status: number) {
    const error = { status, message: "取得できませんでした" };
    return expect(
      client.fetchQuery({
        queryKey,
        queryFn: () => Promise.reject(error),
        retry: false,
      }),
    ).rejects.toBe(error);
  }
  function update(options: Partial<typeof params>) {
    params = { ...params, ...options };
    rerender();
  }
  return { client, current, open, fail, ready, update };
}

it("#481 7-2 AC-6: 別の部屋や別の形のクエリが拒否されても開いている詳細を保つ", async () => {
  const view = mount();
  await view.ready();
  const opened = view.open(thread, parent);
  const otherKeys = [
    changeRequestKeys.detailOpen(otherRoom, parent, opened.id),
    ["別の情報", ROOM_ID, parent, opened.id],
    [...opened.key, "別のページ"],
    ["change-request-detail", ROOM_ID, 481, opened.id],
    [...marksKey, "別のページ"],
    ["change-requests", otherRoom, "marks"],
    [...replyKey, "別のページ"],
  ];
  await act(async () => {
    for (const key of otherKeys) {
      await view.fail(key, 404);
      expect(view.client.getQueryState(opened.key)).toBeDefined();
      expect(view.current().store.isVisible(opened.id)).toBe(true);
    }
  });
});

it.each([403, 404])(
  "#481 7-2 AC-6: 詳細の%sを受けた時点で投稿または部屋の詳細だけを閉じる",
  async (status) => {
    const view = mount();
    await view.ready();
    const first = view.open(thread, parent);
    const other = view.open("room", another);
    const fresh = view.open("room", parent, false);
    let finishRefresh!: (page: typeof marksPage) => void;
    const refresh = new Promise<typeof marksPage>((resolve) => {
      finishRefresh = resolve;
    });
    vi.mocked(fetchRoomChangeRequestMarks).mockReturnValueOnce(refresh);
    try {
      await act(async () => {
        await view.fail(fresh.key, status);
        expect(view.client.getQueryState(first.key)).toBeUndefined();
        expect(view.client.getQueryState(fresh.key)).toBeUndefined();
        expect(view.current().store.isVisible(first.id)).toBe(false);
        expect(view.client.getQueryState(other.key) !== undefined).toBe(
          status === 403,
        );
      });
    } finally {
      finishRefresh(marksPage);
      await view.ready();
    }
  },
);

it("#481 7-2 AC-6: 新しい詳細を取得中と一時エラーのときは、成功の通知として古い回を閉じない", async () => {
  const view = mount();
  await view.ready();
  const existing = view.open(thread, parent);
  const fresh = view.open("room", parent, false);
  await act(async () => {
    const failure = view.fail(fresh.key, 500);
    expect(view.client.getQueryState(existing.key)?.status).toBe("success");
    await failure;
    expect(view.client.getQueryState(fresh.key)?.status).toBe("error");
    expect(view.client.getQueryState(existing.key)?.status).toBe("success");
  });
});

it("#481 7-2 AC-6: 部屋の一時エラーは詳細を保ち、拒否を受けると次の成功まで詳細を開けない", async () => {
  const client = newClient();
  const view = mount(client);
  await view.ready();
  const existing = view.open(thread, parent);
  await act(async () => {
    await view.fail(roomKey, 500);
    expect(client.getQueryState(existing.key)).toBeDefined();
    await view.fail(roomKey, 404);
    expect(client.getQueryState(existing.key)).toBeUndefined();
    expect(view.current().store.canOpen(parent)).toBe(false);
    const fetching = client.fetchQuery({
      queryKey: roomKey,
      queryFn: () => Promise.resolve([]),
    });
    expect(view.current().store.canOpen(parent)).toBe(false);
    await fetching;
    expect(view.current().store.canOpen(parent)).toBe(true);
  });
});

it("#481 7-2 AC-6: 部屋の拒否がキャッシュに残っているときは詳細を開けない", async () => {
  const client = newClient();
  await expect(
    client.fetchQuery({
      queryKey: roomKey,
      queryFn: () => Promise.reject({ status: 403, message: "閲覧できません" }),
    }),
  ).rejects.toMatchObject({ status: 403 });
  const view = mount(client);
  await view.ready();
  expect(view.current().store.canOpen(parent)).toBe(false);
});

it.each(["marks", "thread", "detail"])(
  "#481 7-2 AC-6: %s の失効を受けた時点で詳細のキーを捨てる",
  async (source) => {
    const view = mount();
    await view.ready();
    const opened = view.open(thread, parent);
    await act(async () => {
      if (source === "marks") await view.fail(marksKey, 500);
      if (source === "thread") await view.fail(replyKey, 404);
      if (source === "detail")
        view.client.removeQueries({ queryKey: opened.key, exact: true });
      expect(view.client.getQueryState(opened.key)).toBeUndefined();
      expect(view.current().store.isVisible(opened.id)).toBe(false);
      expect(view.current().store.current(thread, parent)).toBeUndefined();
    });
  },
);

it.each([401, 403, 404])(
  "#505 レビュー3回目・1: スレッドの %s は親と返信の詳細を捨て、次の成功まで開けない",
  async (status) => {
    const view = mount();
    await view.ready();
    const parentDetail = view.open(thread, parent);
    const replyDetail = view.open(thread, another);
    const roomDetail = view.open("room", parent, false);
    const { store } = view.current();
    await act(async () => {
      await view.fail(replyKey, 500);
      expect(store.isVisible(parentDetail.id)).toBe(true);
      expect(store.isVisible(replyDetail.id)).toBe(true);
      await view.fail(replyKey, status);
      expect(view.client.getQueryState(parentDetail.key)).toBeUndefined();
      expect(view.client.getQueryState(replyDetail.key)).toBeUndefined();
      expect(store.isVisible(roomDetail.id)).toBe(true);
      store.open(thread, parent, ["edit"]);
      expect(store.current(thread, parent)).toBeUndefined();
      await view.fail(replyKey, 500);
      store.open(thread, another, ["edit"]);
      expect(store.current(thread, another)).toBeUndefined();

      const listener = vi.fn();
      const stop = store.subscribe(listener);
      try {
        await view.fail(replyKey, status);
        expect(listener).not.toHaveBeenCalled();
      } finally {
        stop();
      }
      await view.client.fetchQuery({
        queryKey: replyKey,
        queryFn: async () => [],
      });
      store.open(thread, parent, ["edit"]);
      expect(store.current(thread, parent)).toBeDefined();
    });
  },
);

it.each([401, 403, 404])(
  "#505 レビュー3回目・1: 部屋の %s は部屋とスレッドの開いた詳細を失効させる",
  async (status) => {
    const view = mount();
    await view.ready();
    const roomDetail = view.open("room", parent);
    const threadDetail = view.open(thread, another);
    await act(async () => {
      await view.fail(roomKey, status);
      expect(view.client.getQueryState(roomDetail.key)).toBeUndefined();
      expect(view.client.getQueryState(threadDetail.key)).toBeUndefined();
      expect(view.current().store.canOpen(parent)).toBe(false);
    });
    // 401 はログインの共通処理に任せ、403・404 では依頼の印を確かめ直す。
    await waitFor(() =>
      expect(fetchRoomChangeRequestMarks).toHaveBeenCalledTimes(
        status === 401 ? 1 : 2,
      ),
    );
  },
);

it("#505 レビュー3回目・1: 利用者が未確定の間は印が残っていても詳細を開けない", () => {
  const client = newClient();
  client.setQueryData<Marks>(marksKey, new Map([[parent, ["edit"]]]));
  const view = mount(client, { id: undefined });
  const { store } = view.current();
  act(() => {
    store.open("room", parent, ["edit"]);
    store.open(thread, parent, ["edit"]);
  });
  expect(store.current("room", parent)).toBeUndefined();
  expect(store.current(thread, parent)).toBeUndefined();
});

it("#505 レビュー3回目・1: キャッシュにあるスレッドの拒否は、そのスレッドだけに適用する", async () => {
  const client = newClient();
  await expect(
    client.fetchQuery({
      queryKey: replyKey,
      queryFn: () => Promise.reject({ status: 403, message: "閲覧できません" }),
    }),
  ).rejects.toMatchObject({ status: 403 });
  const view = mount(client);
  await view.ready();
  const { store } = view.current();
  act(() => {
    store.open(thread, parent, ["edit"]);
    expect(store.current(thread, parent)).toBeUndefined();
  });
  view.update({ parentMessageId: another });
  const nextThread = `thread:${another}` as const;
  await act(async () => {
    const open = view.open(nextThread, another);
    await view.fail(replyKey, 403);
    expect(store.isVisible(open.id)).toBe(true);
    expect(client.getQueryState(open.key)).toBeDefined();
  });
});

it("#481 7-2 AC-6: スレッドを切り替えた後も部屋一覧を保ち、利用者が替わると残った詳細を破棄する", async () => {
  const client = newClient();
  const view = mount(client);
  await view.ready();
  const oldThread = view.open(thread, parent);
  const oldRoom = view.open("room", another);
  const oldStore = view.current().store;
  const notifyDeleted = vi.spyOn(oldStore, "expireDeletedTarget");
  try {
    view.update({ parentMessageId: another });
    expect(client.getQueryState(oldThread.key)).toBeUndefined();
    expect(client.getQueryState(oldRoom.key)?.status).toBe("success");
    view.update({ selfId: "01JTESTUSER000000000000482" });
    expect(view.current().store).not.toBe(oldStore);
    expect(client.getQueryState(oldRoom.key)).toBeUndefined();
    confirmChangeRequestTargetDeleted(client, ROOM_ID, another);
    expect(notifyDeleted).not.toHaveBeenCalled();
  } finally {
    notifyDeleted.mockRestore();
  }
});

it("#481 7-2 AC-6: 利用者が確定するまでは取得済みの要約を使わない", () => {
  const client = newClient();
  client.setQueryData<Marks>(marksKey, new Map([[parent, ["edit"]]]));
  const view = mount(client, { id: undefined });
  expect(view.current().kindsOf(parent)).toEqual([]);
  expect(fetchRoomChangeRequestMarks).not.toHaveBeenCalled();
});

it("#481 7-2 AC-6: 案内が投稿行より先に描画されても、要約の再取得で新しい印が出る", async () => {
  vi.mocked(fetchRoomChangeRequestMarks).mockResolvedValueOnce({
    items: [],
    nextCursor: null,
  });
  const view = mount();
  await view.ready();
  expect(view.client.getQueryState(marksKey)?.status).toBe("success");
  expect(view.current().kindsOf(parent)).toEqual([]);
  await act(() => view.client.invalidateQueries({ queryKey: marksKey }));
  await waitFor(() => expect(view.current().kindsOf(parent)).toEqual(["edit"]));
});
