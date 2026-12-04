import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderApp, SHELL_USER } from "../../test/app-shell-harness";
import { member, respondProfileWorld } from "../../test/profile-handlers";
import { server } from "../../test/server";

const NOTICE = "最新の状態を取得できませんでした。自動で取り直します";
const AWAY = {
  kind: "away",
  returnAt: "2026-12-05T06:30:00.000Z",
  message: null,
} as const;

beforeEach(() => {
  // 通信と React の通知は実時間のまま処理し、定期取得の時計だけ進める。
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-12-04T06:00:00.000Z"));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

async function memberRow() {
  const row = await screen.findByRole("row", { name: /テスト社員001/ });
  return within(row);
}

it("#440 AC-1 T-2 社員一覧は初回取得から 30,000 ミリ秒で取り直す", async () => {
  const world = respondProfileWorld({ members: [member(1)] });
  renderApp("/members");
  const row = await memberRow();
  expect(row.getByText("在席")).toBeDefined();
  expect(world.listRequests).toHaveLength(1);
  world.members[0].status = AWAY;

  await advance(29_999);
  expect(world.listRequests).toHaveLength(1);
  expect(row.getByText("在席")).toBeDefined();
  await advance(1);
  await waitFor(() => expect(world.listRequests).toHaveLength(2));
  expect(await row.findByText("外出")).toBeDefined();
  expect(row.getByText(/戻り予定/)).toBeDefined();
});

it("#440 AC-1 T-3 DM の相手の候補も開いたまま取り直す", async () => {
  const world = respondProfileWorld({ members: [member(1)] });
  renderApp("/dms/new");
  const candidate = (await screen.findByText("テスト社員001")).closest("li");
  if (candidate === null) throw new Error("DM の相手の候補がありません");
  const row = within(candidate);
  expect(row.getByText("在席")).toBeDefined();
  world.members[0].status = AWAY;
  await advance(30_000);
  expect(await row.findByText("外出")).toBeDefined();
});

it.each(["隠れたタブ", "オフライン"])(
  "#440 AC-3 T-12/T-13 %s の間は定期取得せず、戻るとすぐに取り直す",
  async (mode) => {
    const world = respondProfileWorld({ members: [member(1)] });
    let profileRequests = 0;
    server.use(
      http.get("/api/me/profile", () => {
        profileRequests += 1;
        return HttpResponse.json({ ...SHELL_USER, ...world.self });
      }),
    );
    renderApp("/members");
    const row = await memberRow();
    const banner = within(await screen.findByRole("banner"));
    await banner.findByRole("button", { name: /ステータス.*在席/ });
    expect(row.getByText("在席")).toBeDefined();
    expect(profileRequests).toBe(1);
    expect(world.listRequests).toHaveLength(1);

    const visibility = vi.spyOn(document, "visibilityState", "get");
    const setAvailable = (available: boolean) => {
      act(() => {
        if (mode === "オフライン") onlineManager.setOnline(available);
        else {
          visibility.mockReturnValue(available ? "visible" : "hidden");
          document.dispatchEvent(
            new Event("visibilitychange", { bubbles: true }),
          );
        }
      });
    };

    setAvailable(false);
    world.self.status = AWAY;
    world.members[0].status = AWAY;
    await advance(90_000);
    expect(world.listRequests).toHaveLength(1);
    expect(profileRequests).toBe(1);
    expect(row.getByText("在席")).toBeDefined();

    setAvailable(true);
    expect(await row.findByText("外出")).toBeDefined();
    await banner.findByRole("button", { name: /ステータス.*外出/ });
    expect(world.listRequests).toHaveLength(2);
    expect(profileRequests).toBe(2);
  },
);

it("#440 AC-3 T-15 社員一覧は取り直しが 500 でも行を保ち、回復すると知らせを消す", async () => {
  const world = respondProfileWorld({ members: [member(1)] });
  let failed = false;
  server.use(
    http.get("/api/users", () => {
      if (failed)
        return HttpResponse.json({ code: "INTERNAL" }, { status: 500 });
    }),
  );
  renderApp("/members");
  const row = await memberRow();
  failed = true;
  await advance(30_000);
  const notice = await screen.findByText(NOTICE);
  expect(notice.closest('[role="status"]')).not.toBeNull();
  expect(row.getByText("在席")).toBeDefined();
  failed = false;
  world.members[0].status = AWAY;
  await advance(30_000);
  expect(await row.findByText("外出")).toBeDefined();
  expect(screen.queryByText(NOTICE)).toBeNull();
});

it("#440 AC-3 T-15 社員一覧の初回取得が 500 ならエラーだけを出す", async () => {
  respondProfileWorld();
  server.use(
    http.get("/api/users", () =>
      HttpResponse.json({ code: "INTERNAL" }, { status: 500 }),
    ),
  );
  renderApp("/members");
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByText(NOTICE)).toBeNull();
});
