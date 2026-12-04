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
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dmDetail } from "../../test/dm-handlers";
import { message, respondMessages } from "../../test/message-handlers";
import { server } from "../../test/server";
import { DmView } from "./components/DmView";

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
  const state = { status: initialStatus, requests: 0 };
  const messages = respondMessages([message(1, { body: "テスト用の投稿" })]);
  server.use(
    http.get(`/api/dms/${detail.roomId}`, () => {
      state.requests += 1;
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
        <DmView roomId={detail.roomId} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { detail, state, messages };
}

const messageInput = () => screen.getByRole("textbox", { name: "メッセージ" });
const AWAY = {
  kind: "away",
  returnAt: "2026-12-05T06:30:00.000Z",
  message: null,
} as const;

it("#440 AC-1 T-5 DM 詳細は 30 秒で取り直し、404 で止まる。メッセージの 2 秒間隔は独立している", async () => {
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
  await advance(30_000);
  expect(await screen.findByText("この DM は見つかりません")).toBeDefined();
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
