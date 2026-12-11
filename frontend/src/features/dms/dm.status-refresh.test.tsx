import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dmDetail } from "../../test/dm-handlers";
import { message, respondMessages } from "../../test/message-handlers";
import { deferred } from "../../test/search-handlers";
import { server } from "../../test/server";
import { DmAccessLostNotice, DmView } from "./components/DmView";
import { CurrentUrl } from "../../test/thread-harness";

const NOTICE = "最新の状態を取得できませんでした。自動で取り直します";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-12-04T06:00:00.000Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

function showDm(initialStatus = 200) {
  const detail = dmDetail(1);
  const state: {
    status: number;
    requests: number;
    pause?: { started: () => void; released: Promise<void> };
  } = {
    status: initialStatus,
    requests: 0,
  };
  const messages = respondMessages([message(1, { body: "テスト用の投稿" })]);
  server.use(
    http.get(`/api/dms/${detail.roomId}`, async () => {
      state.requests += 1;
      const pause = state.pause;
      pause?.started();
      await pause?.released;
      return state.status === 200
        ? HttpResponse.json(detail)
        : HttpResponse.json(
            { code: "TEST_ERROR", message: "DM を取得できませんでした" },
            { status: state.status },
          );
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/dms/${detail.roomId}`]}>
        <Routes>
          <Route
            path="/dms/:roomId"
            element={<DmView roomId={detail.roomId} />}
          />
          <Route path="/dms" element={<DmAccessLostNotice />} />
        </Routes>
        <CurrentUrl />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, detail, state, messages };
}

const messageInput = () => screen.getByRole("textbox", { name: "メッセージ" });
const AWAY = {
  kind: "away",
  returnAt: "2026-12-05T06:30:00.000Z",
  message: null,
} as const;

it("#505 C-240-5・#440 AC-1 T-5 DM 詳細は30秒で取り直し、404で閲覧中のDMから一覧へ移る", async () => {
  const { detail, state, messages } = showDm();
  await screen.findByText("在席");
  await screen.findByText("テスト用の投稿");
  const initialReads = messages.requests.length;
  detail.partner.status = AWAY;
  await advance(2_000);
  await waitFor(() =>
    expect(messages.requests.length).toBeGreaterThan(initialReads),
  );
  expect(state.requests).toBe(1);
  await advance(28_000);
  expect(await screen.findByText("外出")).toBeDefined();
  expect(screen.getByText(/戻り予定/)).toBeDefined();

  state.status = 404;
  server.use(
    http.get("/api/dms", () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
  );
  await advance(30_000);
  expect(
    await screen.findByText(
      "この DM を表示できなくなったため、DM の一覧に移りました",
    ),
  ).toBeDefined();
  expect(screen.getByTestId("url").textContent).toBe("/dms");
  expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
  expect(state.requests).toBe(3);
  await advance(90_000);
  expect(state.requests).toBe(3);
});

it("#440 AC-3 T-15 DM 詳細の取得が一時的に失敗しても相手と入力中の文章を保つ", async () => {
  const { detail, state } = showDm();
  await screen.findByText("在席");
  const input = await screen.findByRole("textbox", { name: "メッセージ" });
  fireEvent.change(input, { target: { value: "テスト用の未送信メッセージ" } });
  state.status = 500;
  await advance(30_000);
  const notice = await screen.findByText(NOTICE);
  expect(notice.closest('[role="status"]')).not.toBeNull();
  expect(screen.getByRole("heading", { name: /テスト相手001/ })).toBeDefined();
  expect(screen.getByText("テスト用の投稿")).toBeDefined();
  expect(messageInput()).toBe(input);
  expect(input).toHaveProperty("value", "テスト用の未送信メッセージ");

  state.status = 200;
  detail.partner.status = AWAY;
  await advance(30_000);
  expect(await screen.findByText("外出")).toBeDefined();
  expect(screen.queryByText(NOTICE)).toBeNull();
  expect(messageInput()).toHaveProperty("value", "テスト用の未送信メッセージ");
});

it("#440 AC-3 T-15 DM 詳細の初回取得が 500 ならエラーだけを出す", async () => {
  showDm(500);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "DM を取得できませんでした",
  );
  expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
  expect(screen.queryByText(NOTICE)).toBeNull();
});

it("#505 C-240-2: S-06 の定期更新で DM 詳細だけが失敗しても、入力欄を保って詳細だけを一度取り直せる", async () => {
  const { client, detail, state, messages } = showDm();
  await screen.findByText("在席");
  const input = await screen.findByRole("textbox", { name: "メッセージ" });
  fireEvent.change(input, { target: { value: "[UNIT_TEST_505]下書き" } });
  state.status = 500;
  await advance(30_000);
  const notice = await screen.findByText(NOTICE);
  const button = screen.getByRole("button", { name: "もう一度読み込む" });
  expect(notice.closest('[role="status"]')).not.toBeNull();
  expect(screen.getByRole("heading", { name: /テスト相手001/ })).toBeTruthy();
  const before = messages.requests.length;
  const held = deferred();
  const started = deferred();
  try {
    state.pause = { started: started.release, released: held.promise };
    state.status = 200;
    detail.partner.status = AWAY;
    fireEvent.click(button);
    fireEvent.click(button);
    expect(
      client.isFetching({ queryKey: ["dms", "detail", detail.roomId] }),
    ).toBe(1);
    await started.promise;
    expect(state.requests).toBe(3);
    expect(messageInput()).toBe(input);
    expect(input).toHaveProperty("value", "[UNIT_TEST_505]下書き");
    expect(screen.getByText(NOTICE)).toBeTruthy();
    held.release();
    await screen.findByText("外出");
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(messages.requests).toHaveLength(before);
    expect(state.requests).toBe(3);
  } finally {
    held.release();
  }
});
