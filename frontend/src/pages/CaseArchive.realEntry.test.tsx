// #151 再レビュー（550a4bfb）実POST：実際の S-17（CaseDetailPage）の管理メニューから useArchiveCase のアーカイブの POST を送り、
// その応答を待つ間に中身・概要が 404 になったときの、本物の入口（読み込み直しの待機・知らせ・保留）・見張り・合図・下書きの消去を、
// 応答の結果ごとに数える。応答と概要の取得は MSW の門で止め、読み込み直しは browser-location の差し替えで数える。
//   成功：読み込み直さず、知らせ・合図・消去なし／失敗：読み込み直して喪失を知らせ、下書きを消し、合図を1回
//   失敗の前に別のタブでログインし直した：いまのログインで確かめ直す間は保留で読み込み直しを待ち、確かめ直しの答えの後に1回
//   失敗の前に参加者に戻った（再参加で待ちを破棄）：喪失の処理を走らせない
// 本物の入口は文書ごとの状態を持つので、各テストで新しい文書の本物の入口へ渡す（vi.resetModules）。データはすべて架空（[UNIT_TEST]）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse, delay } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissAccessLossNotice,
  takeAccessLossNotice,
} from "../features/access-loss/access-loss-notice";
import { reloadPage } from "../features/access-loss/browser-location";
import {
  holdAccessLossReload,
  noteDraftsRemain,
  requestAccessLossReload,
  withdrawAccessLoss,
} from "../features/access-loss/reload-after-access-loss";
import { authKeys } from "../features/auth";
import { ReauthProvider } from "../features/auth/ReauthProvider";
import { caseKeys } from "../features/cases";
import { TEST_USER } from "../test/auth-handlers";
import {
  CASE_TEXTS,
  PARTICIPANT_CREATOR,
  caseDetail,
  caseId,
  caseRoomId,
  caseSummary,
} from "../test/case-handlers";
import { chooseCaseMenuItem } from "../test/case-manage-menu";
import { respondTodos, todoItem } from "../test/case-todo-handlers";
import { FakeBroadcastChannel } from "../test/fake-broadcast-channel";
import { apiErrorResponse, message } from "../test/message-handlers";
import { server } from "../test/server";
import { CaseDetailPage } from "./CaseDetailPage";

vi.mock(
  "../features/access-loss/reload-after-access-loss",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    requestAccessLossReload: vi.fn(() => Promise.resolve()),
    noteDraftsRemain: vi.fn(),
    holdAccessLossReload: vi.fn(() => () => undefined),
    withdrawAccessLoss: vi.fn(),
  }),
);
vi.mock("../features/access-loss/browser-location", () => ({
  reloadPage: vi.fn(),
  replacePage: vi.fn(),
}));

const N = 5518;
const USER = TEST_USER.id;
const DIALOG = /をアーカイブしますか/;
const SECRET = "[UNIT_TEST]5518実POSTの案件の説明";
const CHANNEL = "internal-system:access-loss:v1";
const GENERATION_KEY = "internal-system:login-generation:v1";
const DRAFT_KEY = `internal-system:draft:v1:${USER}:room:${caseRoomId(N)}`;

/** 新しい文書の本物の入口へ渡す（呼び出しの記録は vi.fn に残る） */
async function useRealEntry() {
  vi.resetModules();
  const actual = await vi.importActual<
    typeof import("../features/access-loss/reload-after-access-loss")
  >("../features/access-loss/reload-after-access-loss");
  vi.mocked(requestAccessLossReload).mockImplementation((client, request) =>
    actual.requestAccessLossReload(client, request),
  );
  vi.mocked(noteDraftsRemain).mockImplementation((ownerId) =>
    actual.noteDraftsRemain(ownerId),
  );
  vi.mocked(holdAccessLossReload).mockImplementation((ownerId) =>
    actual.holdAccessLossReload(ownerId),
  );
  vi.mocked(withdrawAccessLoss).mockImplementation((ownerId, id) =>
    actual.withdrawAccessLoss(ownerId, id),
  );
}

function gateOf() {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

type World = {
  /** 中身・概要が 404 になる（サーバーで外された・アーカイブが確定した） */
  gone: boolean;
  /** アーカイブの応答の結果と、応答を止める門 */
  outcome: "success" | "failure";
  response: ReturnType<typeof gateOf>;
  /** 概要の取得を止める門（null なら止めない） */
  summaryGate: Promise<void> | null;
  summaryReads: number;
};

function world(outcome: World["outcome"]) {
  const state: World = {
    gone: false,
    outcome,
    response: gateOf(),
    summaryGate: null,
    summaryReads: 0,
  };
  const todos = respondTodos([todoItem(1)]);
  const notFound = () =>
    apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.summaryReads += 1;
      const gone = state.gone;
      if (state.summaryGate !== null) await state.summaryGate;
      return gone
        ? notFound()
        : HttpResponse.json(caseSummary(N, { canManage: true }));
    }),
    http.get("/api/cases/:caseId/detail", () =>
      state.gone
        ? notFound()
        : HttpResponse.json(
            caseDetail(N, {
              description: SECRET,
              participants: [PARTICIPANT_CREATOR],
            }),
          ),
    ),
    http.get("/api/rooms/:roomId/messages", () =>
      state.gone
        ? notFound()
        : HttpResponse.json({
            items: [
              message(1, { roomId: caseRoomId(N), body: "[UNIT_TEST]5518" }),
            ],
            nextCursor: null,
            hasMore: false,
          }),
    ),
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
    http.get("/api/cases", async () => {
      await delay("infinite");
      return HttpResponse.json({ items: [], nextCursor: null });
    }),
    http.post("/api/cases/:caseId/delete", async () => {
      if (state.outcome === "success") state.gone = true;
      await state.response.promise;
      return state.outcome === "success"
        ? HttpResponse.json({
            id: caseId(N),
            archivedAt: "2026-12-18T00:00:00.000Z",
          })
        : apiErrorResponse(500, "INTERNAL_ERROR", "[UNIT_TEST]5518失敗");
    }),
  );
  return { state, todos };
}

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  const session = {
    user: TEST_USER,
    mustChangePassword: false,
    reauthenticatedAt: new Date().toISOString(),
    permissions: [],
  };
  client.setQueryData(authKeys.session, session);
  server.use(http.get("/api/auth/session", () => HttpResponse.json(session)));
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/cases/${caseId(N)}`]}>
        <ReauthProvider>
          <Routes>
            <Route path="/cases/:caseId" element={<CaseDetailPage />} />
            <Route path="/cases" element={<p>案件の一覧の画面</p>} />
          </Routes>
        </ReauthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, user, view };
}

/** 画面からアーカイブを送り、応答を待つ間に中身・概要が 404 になる（S-17 は本人の操作の結果を待つ） */
async function archiveThenGone(outcome: World["outcome"]) {
  const { state, todos } = world(outcome);
  localStorage.setItem(
    DRAFT_KEY,
    JSON.stringify({ body: "[UNIT_TEST]5518の下書き", updatedAt: Date.now() }),
  );
  const rendered = renderScreen();
  await screen.findByText(SECRET);
  await chooseCaseMenuItem(rendered.user, "アーカイブ");
  const dialog = await screen.findByRole("dialog", { name: DIALOG });
  await rendered.user.click(
    within(dialog).getByRole("button", { name: "アーカイブ" }),
  );
  state.gone = true;
  todos.failWith = {
    status: 404,
    code: "NOT_FOUND",
    message: CASE_TEXTS.notFound,
  };
  await rendered.client.invalidateQueries({
    queryKey: caseKeys.todos(USER, caseId(N)),
  });
  await waitFor(() => expect(screen.queryByText(SECRET)).toBeNull());
  return { ...rendered, state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

function noticeAfterReload(client: QueryClient) {
  const kind = takeAccessLossNotice(client);
  dismissAccessLossNotice();
  return kind;
}

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
  await useRealEntry();
});
afterEach(() => {
  vi.mocked(reloadPage).mockClear();
});

describe("#151 再レビュー（550a4bfb）実POST：実際の S-17 からのアーカイブの応答の前に 404 が届いたとき", () => {
  it("#151 実POST（成功）: 読み込み直さず、喪失を知らせず、下書きを消さず、合図も送らない", async () => {
    const { client, state } = await archiveThenGone("success");
    expect(reloadPage).not.toHaveBeenCalled();
    state.response.release();
    await screen.findByText("案件の一覧の画面");
    await settle();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(noticeAfterReload(client)).toBeNull();
    expect(localStorage.getItem(DRAFT_KEY)).toContain("5518の下書き");
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });

  it("#151 実POST（失敗）: 失敗の後に1回だけ読み込み直し、喪失を知らせ、下書きを消し、合図を1回送る", async () => {
    const { client, state } = await archiveThenGone("failure");
    await settle();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();
    state.response.release();
    await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
    expect(noticeAfterReload(client)).toBe("lost");
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
  });

  it("#151 実POST（失敗の前に別のタブでログインし直した）: いまのログインの確かめ直しの答えまで保留で読み込み直しを待ち、答えの後に1回だけ読み込み直して知らせる", async () => {
    const { client, state } = await archiveThenGone("failure");
    await settle();
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    const recheck = gateOf();
    state.summaryGate = recheck.promise;
    const reads = state.summaryReads;
    state.response.release();
    await waitFor(() => expect(state.summaryReads).toBe(reads + 1));
    await settle();
    // いまのログインの確かめ直しの間は、保留で読み込み直しを待つ
    expect(reloadPage).not.toHaveBeenCalled();
    recheck.release();
    await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
    expect(noticeAfterReload(client)).toBe("lost");
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
  });

  it("#151 実POST（失敗の前に参加者に戻った）: 再参加で本人の操作の待ちを破棄し、失敗が届いても喪失の処理を走らせない", async () => {
    const { client, state } = await archiveThenGone("failure");
    await settle();
    state.gone = false;
    await client.invalidateQueries({
      queryKey: caseKeys.summary(USER, caseId(N)),
    });
    await settle();
    state.response.release();
    await settle();
    await settle();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(noticeAfterReload(client)).toBeNull();
    expect(localStorage.getItem(DRAFT_KEY)).toContain("5518の下書き");
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });
});
