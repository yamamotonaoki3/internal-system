import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { channelItem, respondChannels } from "../../../test/channel-handlers";
import { deferred } from "../../../test/search-handlers";
import { server } from "../../../test/server";
import { respondUnread } from "../../../test/unread-handlers";
import { JoinedChannelsSection } from "../../channels";
import { forgetCaseContent } from "./useCaseWrites";

const FIRST = channelItem("1", {
  name: "[UNIT_TEST]片付ける部屋",
  joined: true,
});
const OTHER = channelItem("2", { name: "[UNIT_TEST]別の部屋", joined: true });
const USER = "01JTESTUSER431000000000001";
const CASE = "01JTESTCASE431000000000001";
const KEY = ["unread", "counts"] as const;
const ERROR_TEXT =
  "未読の件数を取得できません。しばらくすると自動で取り直します";
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() =>
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    now: new Date("2026-12-03T00:00:00Z"),
  }),
);
afterEach(() => vi.useRealTimers());

it("#431 AC-3: 未読が初回取得の前なら、案件を片付けても空の件数を作らない", async () => {
  const client = new QueryClient();
  client.getQueryCache().build(client, { queryKey: KEY });
  const before = client.getQueryState(KEY);
  expect(before).toMatchObject({ status: "pending", data: undefined });
  await forgetCaseContent(client, USER, CASE, FIRST.roomId);
  expect(client.getQueryState(KEY)).toBe(before);
});

async function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  respondChannels([FIRST, OTHER]);
  const world = respondUnread({
    counts: { [FIRST.roomId]: 4, [OTHER.roomId]: 7 },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <JoinedChannelsSection linkClassName={() => ""} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  onTestFinished(() => {
    view.unmount();
    client.clear();
  });
  await screen.findByRole("link", { name: /片付ける部屋\s+未読 4件/ });
  await screen.findByRole("link", { name: /別の部屋\s+未読 7件/ });
  expect(world.listRequests).toHaveLength(1);
  return {
    client,
    world,
    forget: () =>
      act(() => forgetCaseContent(client, USER, CASE, FIRST.roomId)),
  };
}

function expectHidden() {
  expect(screen.getByText(ERROR_TEXT)).toBeTruthy();
  expect(screen.getByRole("link", { name: OTHER.name })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /未読 \d件/ })).toBeNull();
}

it.each([403, 500])(
  "#431 AC-1・AC-2: 未読の取得が %s の間に案件を片付けても、件数を表示せずエラーを保つ",
  async (status) => {
    const { client, world, forget } = await setup();
    world.failList = { status, times: 1 };
    await advance(2000);
    await screen.findByText(ERROR_TEXT);
    const before = client.getQueryState<ReadonlyMap<string, number>>(KEY);
    expect(before).toMatchObject({ status: "error", error: { status } });
    expect(before?.data?.get(OTHER.roomId)).toBe(7);
    expect(world.listRequests).toHaveLength(2);
    expectHidden();

    await forget();
    expect(client.getQueryState(KEY)).toBe(before);
    expectHidden();
    world.counts.delete(FIRST.roomId);
    world.counts.set(OTHER.roomId, 3);
    if (status === 403) {
      await advance(6000);
      expect(world.listRequests).toHaveLength(2);
      expectHidden();
    } else {
      await advance(2000);
      await screen.findByRole("link", { name: /別の部屋\s+未読 3件/ });
      expect(world.listRequests).toHaveLength(3);
      expect(client.getQueryState(KEY)).toMatchObject({
        status: "success",
        error: null,
        data: new Map([[OTHER.roomId, 3]]),
      });
      expect(screen.queryByText(ERROR_TEXT)).toBeNull();
    }
  },
);

it("#431 AC-2・AC-3: 正常時の後片付けは対象の件数だけを除き、その後の403は残りの件数も隠す", async () => {
  const { client, world, forget } = await setup();
  await forget();
  await screen.findByRole("link", { name: FIRST.name });
  expect(
    screen.getByRole("link", { name: /別の部屋\s+未読 7件/ }),
  ).toBeTruthy();
  expect(client.getQueryData(KEY)).toEqual(new Map([[OTHER.roomId, 7]]));
  world.failList = { status: 403, times: 1 };
  await advance(2000);
  await screen.findByText(ERROR_TEXT);
  expectHidden();
  await advance(6000);
  expect(world.listRequests).toHaveLength(2);
});

it("#431 AC-3: 正常なデータを表示して取り直し中も、対象の未読だけを片付ける", async () => {
  const { client, forget } = await setup();
  const arrived = vi.fn();
  const gate = deferred();
  onTestFinished(gate.release);
  server.use(
    http.get("/api/me/unread", async () => {
      arrived();
      await gate.promise;
      return HttpResponse.json({
        items: [{ roomId: OTHER.roomId, count: 7 }],
        nextCursor: null,
      });
    }),
  );
  await advance(2000);
  await waitFor(() => expect(arrived).toHaveBeenCalledTimes(1));
  expect(client.getQueryState(KEY)).toMatchObject({
    status: "success",
    fetchStatus: "fetching",
  });
  await forget();
  expect(client.getQueryState(KEY)).toMatchObject({
    fetchStatus: "fetching",
    data: new Map([[OTHER.roomId, 7]]),
  });
  await screen.findByRole("link", { name: FIRST.name });
  gate.release();
  await waitFor(() =>
    expect(client.getQueryState(KEY)?.fetchStatus).toBe("idle"),
  );
});
