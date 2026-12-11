import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  act,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import {
  apiErrorResponse,
  message,
  reply,
  type TestMessage,
} from "../../test/message-handlers";
import { createRenderWatch, type RenderWatch } from "../../test/render-watch";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { newClient, renderInApp } from "../../test/thread-harness";
import { ThreadLayout } from "../threads";
import { messageKeys } from "./api/query-keys";
import { useThreadReplies } from "./hooks/useThreadReplies";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const FILE = {
  id: "01JTEST43600000000000000F1",
  name: "[UNIT_TEST]資料436.txt",
  kind: "document",
  contentType: "text/plain",
  size: 3,
} as const;
const PARENT = message(1, { attachments: [FILE] });
const LATEST = reply(PARENT, 50);
const OLDER = reply(PARENT, 20, { attachments: [FILE] });
const MARK = "整理スペースに登録したファイル";
const FIRST_CURSOR = "old-1";

function page(
  items: TestMessage[],
  nextCursor: string | null = null,
  parent: TestMessage = PARENT,
) {
  return HttpResponse.json({
    items,
    nextCursor,
    hasMore: false,
    parent,
    joined: true,
    roomWritable: true,
    caseRoom: false,
    caseId: null,
    replyBlockedReason: null,
  });
}

function respond(
  older: (cursor: string) => Response | Promise<Response>,
  options: {
    latest?: TestMessage[];
    cursor?: string | null;
    after?: () => Response | Promise<Response>;
  } = {},
) {
  const cursors: string[] = [];
  respondThreadReadOnly();
  server.use(
    http.get("/api/messages/:messageId/replies", ({ request }) => {
      const url = new URL(request.url);
      const cursor = url.searchParams.get("cursor");
      if (cursor !== null) {
        cursors.push(cursor);
        return older(cursor);
      }
      if (url.searchParams.has("after")) return options.after?.() ?? page([]);
      return page(
        options.latest ?? [LATEST],
        options.cursor === undefined ? FIRST_CURSOR : options.cursor,
      );
    }),
  );
  return cursors;
}

function open({
  watch,
  legacyPosition,
  fakeTimers,
}: {
  watch?: RenderWatch;
  legacyPosition?: { focus: string; file: string };
  fakeTimers?: boolean;
} = {}) {
  const params = new URLSearchParams({
    thread: PARENT.id,
    tab: "1",
    ...legacyPosition,
  });
  const layout = <ThreadLayout roomId={PARENT.roomId}>{null}</ThreadLayout>;
  return renderInApp(watch ? <watch.Watch>{layout}</watch.Watch> : layout, {
    fakeTimers,
    path: `/channels/${PARENT.roomId}?${params}`,
  });
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function olderButton() {
  return screen.findByRole("button", { name: "以前の返信を表示" });
}

it("#436・#450 AC-3 FE-14: 以前の返信を取得中はボタンが押せず、応答後は古い順に並ぶ", async () => {
  const pending = deferred<Response>();
  const cursors = respond(() => pending.promise);
  const { user } = open();
  const button = await olderButton();
  await user.click(button);
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
  pending.resolve(page([OLDER]));
  const log = screen.getByRole("log", { name: "返信一覧" });
  await within(log).findByText(OLDER.body ?? "");
  expect(OLDER.body).not.toBeNull();
  expect(log.textContent?.indexOf(OLDER.body ?? "")).toBeLessThan(
    log.textContent?.indexOf(LATEST.body ?? "") ?? 0,
  );
  expect(cursors).toEqual([FIRST_CURSOR]);
  expect(button.isConnected).toBe(false);
});

it("#450 AC-1・AC-3: 以前の位置指定が URL にあっても通常どおりスレッドを開く", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const cursors = respond(() => page([OLDER]));
  try {
    open({ legacyPosition: { focus: OLDER.id, file: FILE.id } });
    await screen.findByText(LATEST.body ?? "");
    const parentRow = screen.getByText(PARENT.body).closest("li");
    if (parentRow === null) throw new Error("親の投稿の行がありません");
    expect(
      within(parentRow).getByRole("link", { name: FILE.name }),
    ).toBeDefined();
    await advance(2_000);
    expect(screen.queryByText(MARK)).toBeNull();
    expect(screen.queryByText(/目的の|登録したファイルは削除/)).toBeNull();
    expect(cursors).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("#450 AC-3 FE-16b: 以前の返信を手動で反映しても定期取得の時刻を保ち、新着を既読にする", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const older = deferred<Response>();
  const fresh = deferred<Response>();
  const latest = reply(PARENT, 80, { body: "[UNIT_TEST] 期限内の新着" });
  const pollTimes: number[] = [];
  const cursors = respond(() => older.promise, {
    after: () => {
      pollTimes.push(Date.now());
      return fresh.promise;
    },
  });
  const reads = respondThreadReadOnly();
  try {
    const { user } = open({ fakeTimers: true });
    const button = await olderButton();
    const started = Date.now();
    await user.click(button);
    await waitFor(() => expect(cursors).toEqual([FIRST_CURSOR]));
    await advance(Math.max(0, started + 1_000 - Date.now()));
    older.resolve(page([OLDER]));
    await screen.findByText(OLDER.body ?? "");
    expect(pollTimes).toEqual([]);
    await advance(Math.max(0, started + 2_000 - Date.now()));
    await waitFor(() => expect(pollTimes).toHaveLength(1));
    expect(pollTimes[0]).toBeLessThanOrEqual(started + 2_000);
    fresh.resolve(
      page([latest], null, { ...PARENT, body: "[UNIT_TEST] 親の編集" }),
    );
    expect(await screen.findByText(latest.body ?? "")).toBeDefined();
    expect(screen.getByText("[UNIT_TEST] 親の編集")).toBeDefined();
    await waitFor(() =>
      expect(reads).toEqual([
        { parentMessageId: PARENT.id, lastReadMessageId: LATEST.id },
        { parentMessageId: PARENT.id, lastReadMessageId: latest.id },
      ]),
    );
    expect(cursors).toEqual([FIRST_CURSOR]);
  } finally {
    older.resolve(page([]));
    fresh.resolve(page([]));
    vi.useRealTimers();
  }
});

it("#436・#450 AC-3 FE-16b: 新着取得中に次の間隔を迎えても、同じ取得と別の問い合わせは増えない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const pending = deferred<Response>();
  let polls = 0;
  let related = 0;
  respond(() => page([]), {
    after: () => {
      polls++;
      return pending.promise;
    },
  });
  const client = newClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  try {
    const view = renderHook(
      () => {
        useQuery({
          queryKey: ["messages", "thread", PARENT.id, "test-related"],
          queryFn: () => Promise.resolve(++related),
        });
        return useThreadReplies(PARENT.id);
      },
      { wrapper },
    );
    await waitFor(() =>
      expect(view.result.current.data?.replies).toHaveLength(1),
    );
    await advance(4_500);
    await waitFor(() => expect(polls).toBe(1));
    expect(related).toBe(1);
    pending.resolve(page([reply(PARENT, 70)]));
    await waitFor(() =>
      expect(view.result.current.data?.replies).toHaveLength(2),
    );
  } finally {
    pending.resolve(page([]));
    vi.useRealTimers();
  }
});

it("#436・#450 AC-3 FE-23: スレッドを切り替え、閉じた後は、前の定期取得を続けない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const client = newClient();
  const other = message(99);
  const polls: string[] = [];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  server.use(
    http.get("/api/messages/:messageId/replies", ({ request, params }) => {
      const parent = params.messageId === PARENT.id ? PARENT : other;
      if (new URL(request.url).searchParams.has("after")) polls.push(parent.id);
      return page([reply(parent, 50)], null, parent);
    }),
  );
  const clear = vi.spyOn(window, "clearInterval");
  const set = vi.spyOn(window, "setInterval");
  const pollingTimer = () => {
    const index = set.mock.calls.findLastIndex(
      ([, interval]) => interval === 2_000,
    );
    const timer = set.mock.results[index]?.value;
    expect(timer).toBeDefined();
    return timer;
  };
  const { result, rerender, unmount } = renderHook(
    ({ parentId }) => useThreadReplies(parentId),
    {
      initialProps: { parentId: PARENT.id },
      wrapper,
    },
  );
  try {
    await waitFor(() => expect(result.current.data?.parent.id).toBe(PARENT.id));
    const oldTimer = pollingTimer();
    clear.mockClear();
    rerender({ parentId: other.id });
    expect(clear).toHaveBeenCalledWith(oldTimer);
    await waitFor(() => expect(result.current.data?.parent.id).toBe(other.id));
    await advance(2_100);
    await waitFor(() => expect(polls).toEqual([other.id]));
    const newTimer = pollingTimer();
    clear.mockClear();
    unmount();
    expect(clear).toHaveBeenCalledWith(newTimer);
    await advance(4_000);
    expect(polls).toEqual([other.id]);
  } finally {
    clear.mockRestore();
    set.mockRestore();
    vi.useRealTimers();
  }
});

it("#436・#450 AC-3 FE-14: 古い返信がなければ読み込みの案内を出さない", async () => {
  const cursors = respond(() => page([]), { cursor: null });
  open();
  await screen.findByText(LATEST.body ?? "");
  expect(screen.queryByRole("button", { name: "以前の返信を表示" })).toBeNull();
  expect(screen.queryByText("目的のメッセージが見つかりません")).toBeNull();
  expect(cursors).toEqual([]);
});

it("#436・#450 AC-3 FE-16: 古い返信を表示した後の定期取得が拒否されたら、その後は要求も表示もしない", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const pending = deferred<Response>();
  const late = reply(PARENT, 5, { body: "[UNIT_TEST] 拒否後の過去の返信" });
  const previous = reply(PARENT, 30, {
    body: "[UNIT_TEST] 表示済みの過去の返信",
  });
  const watch = createRenderWatch([late.body ?? ""]);
  let polls = 0;
  const cursors = respond(
    (cursor) =>
      cursor === FIRST_CURSOR ? page([previous], "old-2") : pending.promise,
    {
      after: () => {
        polls++;
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST] 閲覧不可");
      },
    },
  );
  const { client, user } = open({ watch, fakeTimers: true });
  try {
    await user.click(await olderButton());
    expect(await screen.findByText(previous.body ?? "")).toBeDefined();
    await user.click(await olderButton());
    await waitFor(() => expect(cursors).toEqual([FIRST_CURSOR, "old-2"]));
    watch.arm();
    await advance(2_000);
    expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
    await act(async () => pending.resolve(page([late], "old-3")));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await advance(8_000);
    expect(screen.queryByText(previous.body ?? "")).toBeNull();
    expect(watch.commits()).toBeGreaterThan(0);
    expect(watch.hits).toEqual([]);
    expect(cursors).toEqual([FIRST_CURSOR, "old-2"]);
    expect(polls).toBe(1);
  } finally {
    pending.resolve(page([]));
    vi.useRealTimers();
  }
});

it.each([403, 404])(
  "#505 C-240-5・#450 AC-3 FE-20・FE-21: 以前の返信の取得が %s なら親と返信をすぐに隠して捨てる",
  async (status) => {
    let polls = 0;
    const pending = deferred<Response>();
    const cursors = respond(
      () => apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST] 閲覧拒否"),
      {
        after: () => {
          polls++;
          return pending.promise;
        },
      },
    );
    const { client, user } = open();
    try {
      await user.click(await olderButton());
      expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
      expect(screen.queryByText(PARENT.body ?? "")).toBeNull();
      expect(screen.queryByText(LATEST.body ?? "")).toBeNull();
      expect(
        client.getQueryState(messageKeys.thread(PARENT.id)),
      ).toBeUndefined();
      expect(cursors).toEqual([FIRST_CURSOR]);
      expect(polls).toBe(0);
    } finally {
      pending.resolve(page([]));
    }
  },
);

it("#436・#450 AC-3 FE-20: 読み込みが失敗したら自動で再試行せず、取得済みの返信を残す", async () => {
  let fail = true;
  const cursors = respond(() =>
    fail
      ? apiErrorResponse(500, "INTERNAL_ERROR", "検証用の失敗")
      : page([OLDER]),
  );
  const { user } = open();
  await user.click(await olderButton());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "以前の返信を読み込めませんでした",
  );
  expect(screen.getByText(LATEST.body ?? "")).toBeDefined();
  expect(cursors).toEqual([FIRST_CURSOR]);
  fail = false;
  await user.click(await olderButton());
  expect(await screen.findByText(OLDER.body ?? "")).toBeDefined();
  expect(screen.getByText(LATEST.body ?? "")).toBeDefined();
  expect(cursors).toEqual([FIRST_CURSOR, FIRST_CURSOR]);
});

it("#436・#450 AC-3 FE-23: スレッドを閉じると古い返信の要求を中止する", async () => {
  // MSW は中止を Request.signal に反映しないため、ブラウザーの通信を止める呼び出しを確かめる。
  const abort = vi.spyOn(XMLHttpRequest.prototype, "abort");
  const received = deferred<void>();
  const pending = deferred<Response>();
  respond(() => {
    received.resolve();
    return pending.promise;
  });
  try {
    const { user } = open();
    const close = await screen.findByRole("button", {
      name: "スレッドを閉じる",
    });
    await user.click(await olderButton());
    await received.promise;
    await user.click(close);
    await waitFor(() => expect(abort).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("url").textContent).toBe(
      `/channels/${PARENT.roomId}?tab=1`,
    );
    expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
  } finally {
    pending.resolve(page([OLDER]));
    abort.mockRestore();
  }
});
