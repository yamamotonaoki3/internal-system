import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import {
  apiErrorResponse,
  message,
  reply,
  type TestMessage,
} from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { respondThreadReadOnly } from "../../../test/thread-handlers";
import { renderPane } from "../../../test/thread-harness";
import { authKeys } from "../../auth";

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
    expect(screen.getByText("[UNIT_TEST] 別の人の新着")).toBeDefined();
    expect(screen.getByText("[UNIT_TEST] 過去の返信")).toBeDefined();
    await view.user.click(screen.getByRole("button", BUTTON));
    await waitFor(() => expect(view.cursors).toEqual(["older", "next"]));
  },
);

it.each([403, 404, 500])(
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
    expect(view.client.getQueryState(key)?.status).toBe("error");
    await act(async () => view.older.resolve(page([OLDER], "next")));
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(view.client.getQueryState(key)?.status).toBe("error");
    expect(screen.queryByText("[UNIT_TEST] 過去の返信")).toBeNull();
    expect(screen.queryByRole("button", BUTTON)).toBeNull();
    if (status === 404)
      expect(screen.getByText("スレッドが見つかりません")).toBeDefined();
    if (status === 500) {
      expect(
        await screen.findByText(/最新の状態を確かめられないため/),
      ).toBeDefined();
      view.pollWith(() => page([]));
      await act(view.refetch);
      await view.user.click(await screen.findByRole("button", BUTTON));
      expect(await screen.findByText("[UNIT_TEST] 過去の返信")).toBeDefined();
    }
  },
);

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

it.each([403, 404])(
  "#436 2-8 AC-3・AC-5 FE-21: 古い側の %s は通常の取得で確かめ直す",
  async (status) => {
    const view = setup();
    await start(view);
    view.pollWith(() =>
      apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST] スレッドなし"),
    );
    view.older.resolve(
      apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST] 古い返信の取得失敗"),
    );
    expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
    expect(view.pollCount()).toBe(1);
    expect(screen.queryByText(/以前の返信を読み込めませんでした/)).toBeNull();
  },
);
