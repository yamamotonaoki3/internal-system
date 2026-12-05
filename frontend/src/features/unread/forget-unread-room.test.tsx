import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { NotificationList } from "../notifications";
import { respondNotifications } from "../../test/notification-handlers";
import { createRenderWatch } from "../../test/render-watch";
import {
  deferUnreadResponse,
  respondUnreadRooms,
  roomSummary,
  type TestUnreadRoom,
} from "../../test/unread-handlers";
import { unreadKeys } from "./api/query-keys";
import { forgetUnreadRoomRow } from "./forget-unread-room";
import { hideRoomRows, nextRoomRowsFetchSeq } from "./room-row-visibility";

const R = {
  ...roomSummary(1, { name: "[UNIT_TEST]240資格を失う案件", count: 49 }),
  kind: "case",
  caseId: roomSummary(3).roomId,
} as const;
const S = roomSummary(2, { name: "[UNIT_TEST]240続けて見える部屋" });
const KEY = () => unreadKeys.rooms;
const SPOKEN = "未読 49件";
const LABEL = "未読のチャンネル・DM";

type Cached = { rooms: TestUnreadRoom[]; fetchSeq: number };
const cached = (client: QueryClient) => client.getQueryData<Cached>(KEY());
const roomList = () => within(screen.getByRole("list", { name: LABEL }));

function RawRoomRows() {
  const state = useQuery<Cached>({
    queryKey: KEY(),
    queryFn: () =>
      Promise.reject(new Error("キャッシュの表示だけを確かめます")),
    enabled: false,
  });
  return state.data?.rooms.map((room) => (
    <p key={room.roomId} aria-label={`未読 ${room.count}件`}>
      {room.name}
    </p>
  ));
}

function show(client: QueryClient, raw = false) {
  respondNotifications();
  const watch = createRenderWatch([R.name, SPOKEN]);
  const view = render(
    <watch.Watch>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          {raw ? <RawRoomRows /> : <NotificationList />}
        </MemoryRouter>
      </QueryClientProvider>
    </watch.Watch>,
  );
  return { ...view, watch };
}

async function showInitial(raw = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const world = respondUnreadRooms([R, S]);
  const fetchSeq = nextRoomRowsFetchSeq(client);
  client.setQueryData<Cached>(KEY(), { rooms: [R, S], fetchSeq });
  const view = show(client, raw);
  await screen.findByText(R.name);
  return { ...view, client, world, fetchSeq };
}

function fetchHeld(client: QueryClient, hold: Promise<TestUnreadRoom[]>) {
  return client.fetchQuery<Cached>({
    queryKey: KEY(),
    retry: false,
    staleTime: 0,
    queryFn: async () => {
      const fetchSeq = nextRoomRowsFetchSeq(client);
      return { fetchSeq, rooms: await hold };
    },
  });
}

describe("#240 AC-1-d 資格を失った部屋の行を一度も描かない", () => {
  it("#240 AC-1-d T-37a: キャッシュが変わる前に資格を失った部屋の行を隠す", async () => {
    const { client } = await showInitial();
    await screen.findByText("新しい通知はありません");
    const previous = cached(client);

    act(() => {
      hideRoomRows(client, R.roomId);
    });

    expect(screen.queryByText(R.name)).toBeNull();
    expect(
      roomList().queryByRole("link", { name: new RegExp(SPOKEN) }),
    ).toBeNull();
    expect(roomList().getByText(S.name)).toBeTruthy();
    expect(cached(client)).toBe(previous);
  });

  it.each([false, true])(
    "#240 AC-1-d T-37a: 古い番号の書き戻しで再描画しても資格を失った行は出ない（除外なしの対照 %s）",
    async (raw) => {
      const { client, watch, fetchSeq } = await showInitial(raw);
      await act(async () => forgetUnreadRoomRow(client, R.roomId));
      await waitFor(() => expect(screen.queryByText(R.name)).toBeNull());
      watch.arm();

      const sentinel = {
        ...S,
        name: "[UNIT_TEST]240古い応答が確定したときだけ出る行",
      };
      await act(async () => {
        client.setQueryData<Cached>(KEY(), { rooms: [R, sentinel], fetchSeq });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      expect(screen.getByText(sentinel.name)).toBeTruthy();
      expect(cached(client)).toEqual({ rooms: [R, sentinel], fetchSeq });
      expect(watch.commits()).toBeGreaterThan(0);
      if (raw) {
        expect(watch.hits).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ needle: R.name }),
            expect.objectContaining({ needle: SPOKEN }),
          ]),
        );
      } else {
        expect(watch.hits).toEqual([]);
        expect(
          roomList().queryByRole("link", { name: new RegExp(SPOKEN) }),
        ).toBeNull();
      }
    },
  );

  it("#240 AC-1-d T-37b: 0〜8 回の継続の中に、除去の後で古い取得が実際に成功する境目がある", async () => {
    const observed: number[] = [];
    for (let steps = 0; steps <= 8; steps += 1) {
      const { client, unmount } = await showInitial();
      const hold = deferUnreadResponse<TestUnreadRoom[]>();
      let removed = false;
      const unsubscribe = client.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") return;
        const data = cached(client);
        const hasR = data?.rooms.some((room) => room.roomId === R.roomId);
        if (event.action.manual && hasR === false) removed = true;
        if (removed && !event.action.manual && hasR) observed.push(steps);
      });
      try {
        await act(async () => {
          const fetching = fetchHeld(client, hold.promise);
          hold.resolve([R, S]);
          for (let n = 0; n < steps; n += 1) await Promise.resolve();
          await Promise.allSettled([
            fetching,
            forgetUnreadRoomRow(client, R.roomId),
          ]);
        });
        await waitFor(() =>
          expect(screen.queryByText(R.name), `継続 ${steps} 回`).toBeNull(),
        );
        expect(screen.getByText(S.name)).toBeTruthy();
      } finally {
        unsubscribe();
        unmount();
      }
    }
    expect(observed.length).toBeGreaterThan(0);
  });

  it("#240 AC-1-d T-37c: 取り消した保留中の取得を解放してもキャッシュにも画面にも戻らない", async () => {
    const { client, watch, fetchSeq } = await showInitial();
    const hold = deferUnreadResponse<TestUnreadRoom[]>();
    watch.arm();
    const fromFetch: (Cached | undefined)[] = [];
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        !event.action.manual
      )
        fromFetch.push(cached(client));
    });
    try {
      await act(async () => {
        const fetched = fetchHeld(client, hold.promise);
        expect(client.getQueryState(KEY())?.fetchStatus).toBe("fetching");
        await forgetUnreadRoomRow(client, R.roomId);
        // キャッシュがあれば、取り消しで復元されたデータが取得の戻り値になる。
        expect(client.getQueryState(KEY())?.fetchStatus).toBe("idle");
        hold.resolve([R, S]);
        expect(await fetched).toEqual({ rooms: [S], fetchSeq });
      });
      await waitFor(() => expect(screen.queryByText(R.name)).toBeNull());
      expect(fromFetch).toEqual([]);
      expect(cached(client)).toEqual({ rooms: [S], fetchSeq });
      expect(watch.hits).toEqual([]);
    } finally {
      hold.resolve([R, S]);
      unsubscribe();
    }
  });

  it("#240 AC-1-d T-37d(1)(2): 新しい取得が取り消しの完了前に成功したら最後の除去の後も行が残る", async () => {
    const { client } = await showInitial();
    const gate = deferUnreadResponse();
    const cancel = client.cancelQueries.bind(client);
    vi.spyOn(client, "cancelQueries").mockImplementationOnce(
      async (filters) => {
        await cancel(filters);
        await gate.promise;
      },
    );
    let completed = false;
    const successful: number[] = [];
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        !event.action.manual
      ) {
        const data = cached(client);
        if (data !== undefined) successful.push(data.fetchSeq);
      }
    });
    try {
      await act(async () => {
        const forgot = forgetUnreadRoomRow(client, R.roomId).then(() => {
          completed = true;
        });
        expect(cached(client)).toEqual({ rooms: [S], fetchSeq: 1 });
        await client.refetchQueries({ queryKey: KEY(), exact: true });
        expect(successful).toEqual([2]);
        expect(cached(client)).toEqual({ rooms: [S, R], fetchSeq: 2 });
        expect(completed).toBe(false);
        gate.resolve();
        await forgot;
      });
      await screen.findByText(R.name);
      expect(cached(client)).toEqual({ rooms: [S, R], fetchSeq: 2 });
    } finally {
      gate.resolve();
      unsubscribe();
    }
  });

  it("#240 AC-1-d T-37d(2)(3): 同期の除去より前に新しい番号の値を置くと、手での書き込みは 0 件", async () => {
    const { client } = await showInitial();
    const gate = deferUnreadResponse();
    const cancel = client.cancelQueries.bind(client);
    let afterNewData = false;
    let writes = 0;
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        afterNewData &&
        event.type === "updated" &&
        event.action.type === "success" &&
        event.action.manual
      )
        writes += 1;
    });
    vi.spyOn(client, "cancelQueries").mockImplementationOnce((filters) => {
      const cancelled = cancel(filters);
      const fetchSeq = nextRoomRowsFetchSeq(client);
      expect(fetchSeq).toBe(2);
      client.setQueryData<Cached>(KEY(), { rooms: [R, S], fetchSeq });
      afterNewData = true;
      return cancelled.then(() => gate.promise);
    });
    try {
      await act(async () => {
        const forgot = forgetUnreadRoomRow(client, R.roomId);
        expect(afterNewData).toBe(true);
        expect(cached(client)).toEqual({ rooms: [R, S], fetchSeq: 2 });
        expect(writes).toBe(0);
        gate.resolve();
        await forgot;
      });
      expect(cached(client)).toEqual({ rooms: [R, S], fetchSeq: 2 });
      expect(writes).toBe(0);
      expect(screen.getByText(R.name)).toBeTruthy();
    } finally {
      gate.resolve();
      unsubscribe();
    }
  });

  it("#240 AC-1-d T-37e: 取得エラーを成功に変えず、部屋は表示しない", async () => {
    const { client, world } = await showInitial();
    world.listStatus = 500;
    await act(async () =>
      client.refetchQueries({ queryKey: KEY(), exact: true }),
    );
    expect(client.getQueryState(KEY())?.status).toBe("error");
    const watchWrite = vi.spyOn(client, "setQueryData");
    await act(async () => forgetUnreadRoomRow(client, R.roomId));
    expect(client.getQueryState(KEY())?.status).toBe("error");
    expect(watchWrite).not.toHaveBeenCalled();
    expect(cached(client)?.rooms).toEqual([R, S]);
    await waitFor(() => expect(screen.queryByText(R.name)).toBeNull());
  });

  it("#240 AC-1-d T-37e: 問い合わせがないときは作らず、後で始めた取得の結果は出す", async () => {
    const client = new QueryClient();
    expect(nextRoomRowsFetchSeq(client)).toBe(1);
    await forgetUnreadRoomRow(client, R.roomId);
    expect(client.getQueryState(KEY())).toBeUndefined();
    respondUnreadRooms([R, S]);
    show(client);
    await screen.findByText(R.name);
    expect(cached(client)).toEqual({
      rooms: [S, R],
      fetchSeq: 2,
    });
  });

  it("#240 AC-1-d・AC-2-a T-37f: 画面に出ない古い部屋を一括既読の本文に含めない", async () => {
    const { client, world, fetchSeq } = await showInitial();
    const shown = { ...S, name: "[UNIT_TEST]240送信する部屋" };
    await act(async () => forgetUnreadRoomRow(client, R.roomId));
    act(() =>
      client.setQueryData<Cached>(KEY(), { rooms: [R, shown], fetchSeq }),
    );
    await screen.findByText(shown.name);
    expect(screen.queryByText(R.name)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "すべて既読にする" }));
    await waitFor(() =>
      expect(world.readBodies).toEqual([
        { rooms: [{ roomId: S.roomId, lastReadMessageId: S.latestMessageId }] },
      ]),
    );
  });
});
