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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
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
import { caseKeys, installCaseAccessLossRelay } from "../features/cases";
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
import {
  FakeBroadcastChannel,
  flushTasks,
  postFromOtherTab,
} from "../test/fake-broadcast-channel";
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

/** 新しい文書の本物の入口へ渡す（呼び出しの記録は vi.fn に残る）。返り値は本物の入口 */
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
  return actual;
}

let realEntry: Awaited<ReturnType<typeof useRealEntry>>;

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
  realEntry = await useRealEntry();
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

// #151 再レビュー（4878420a）実POST の残件：
// (1) 入口の上限の5秒は、最初の入口への要求から数える（アーカイブの POST の開始・本人の操作の30秒とは別）。POST の失敗の後に、別のタブで
//     ログインし直していたので、いまのログインの確かめ直し（保留）が答えを待つ。上限のタイマーは setTimeout の差し替えで捕まえ、手で発火させる
//     （固定時間の待ちに頼らない）：4999ms（発火させない）／5000ms で確かめ直しの決着の直後・終了の処理の前／決着の前（遅い答え）／
//     もう1つの保留を足しても延びない、を比べ、読み込み直し・知らせ・保留の解放・合図・下書きの最終の値を数える。
// (2) 本人の操作の結果を待つ待ち手が複数あり、先頭だけが想定外の例外を投げても、後続（見張りの確定・別のタブの合図からの中継）は決着する
describe("#151 再レビュー（4878420a）実POST：入口の上限の5秒の前後と、複数の待ち手の先頭の例外", () => {
  const LIMIT_MS = 5_000;

  /** 入口の上限のタイマーを捕まえる（ほかのタイマーはそのまま） */
  function captureLimitTimers() {
    const limits: (() => void)[] = [];
    const original = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      handler: () => void,
      timeout?: number,
      ...rest: unknown[]
    ) => {
      if (timeout === LIMIT_MS) {
        limits.push(handler);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return original(handler, timeout, ...rest);
    }) as typeof setTimeout);
    return { limits, restore: () => spy.mockRestore() };
  }

  /** 保留の数え上げ。解放の直前・直後に差し込む処理を持てる */
  function countHolds() {
    const holds = {
      taken: 0,
      released: 0,
      beforeRelease: undefined as (() => void) | undefined,
      afterRelease: undefined as (() => void) | undefined,
    };
    vi.mocked(holdAccessLossReload).mockImplementation((ownerId) => {
      const release = realEntry.holdAccessLossReload(ownerId);
      holds.taken += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        holds.released += 1;
        holds.beforeRelease?.();
        release();
        holds.afterRelease?.();
      };
    });
    return holds;
  }

  type Limit = "notYet" | "afterSettle" | "beforeAnswer" | "extraHold";

  it.each([
    ["4999ms（上限の前）", "notYet", "lost"],
    ["5000ms（確かめ直しの決着の直後・終了の処理の前）", "afterSettle", "lost"],
    [
      "5000ms（決着の前。遅い答えは後から届く）",
      "beforeAnswer",
      "lostDraftsRemain",
    ],
    [
      "5000ms（上限の前にもう1つの保留を足した）",
      "extraHold",
      "lostDraftsRemain",
    ],
  ] as const)(
    "#151 実POST（上限 %s）: 読み込み直しは1回、知らせの種類は上限で決まり、保留の解放・合図は1回で、遅い答えで重ねない",
    async (_name, limit: Limit, expected) => {
      const holds = countHolds();
      const timers = captureLimitTimers();
      try {
        const { client, state } = await archiveThenGone("failure");
        await settle();
        localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
        const recheck = gateOf();
        state.summaryGate = recheck.promise;
        const reads = state.summaryReads;
        // POST の失敗が、最初の入口への要求（ここから上限を数える）
        expect(timers.limits).toHaveLength(0);
        state.response.release();
        await waitFor(() => expect(state.summaryReads).toBe(reads + 1));
        await waitFor(() => expect(holds.taken).toBe(1));
        expect(timers.limits).toHaveLength(1);
        expect(reloadPage).not.toHaveBeenCalled();
        let extraRelease: (() => void) | undefined;
        if (limit === "extraHold") {
          extraRelease = realEntry.holdAccessLossReload(USER);
          // 保留を足しても、上限のタイマーは作り直さない（延びない）
          expect(timers.limits).toHaveLength(1);
        }
        if (limit === "afterSettle")
          holds.afterRelease = () => timers.limits[0]?.();
        if (limit === "beforeAnswer" || limit === "extraHold") {
          timers.limits[0]?.();
          await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
        }
        recheck.release();
        await waitFor(() => expect(holds.released).toBe(1));
        await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
        extraRelease?.();
        await settle();
        expect(reloadPage).toHaveBeenCalledTimes(1);
        expect(timers.limits).toHaveLength(1);
        expect(holds.taken).toBe(1);
        expect(holds.released).toBe(1);
        expect(noticeAfterReload(client)).toBe(expected);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
      } finally {
        timers.restore();
      }
    },
  );

  it("#151 実POST（本人の操作の待ち手が3つ。先頭だけが想定外の例外）: 例外は1回だけ報告し、後続の確定・中継は決着して、読み込み直し・合図・消去は1回ずつ", async () => {
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const holds = countHolds();
    const { client, state } = await archiveThenGone("failure");
    const uninstallRelay = installCaseAccessLossRelay(client);
    try {
      await settle();
      // 3つ目の待ち手：別のタブの合図からの中継（概要の直接の取得は 404 で、本人の操作の結果を待つ）
      const reads = state.summaryReads;
      postFromOtherTab(CHANNEL, { v: 1, userId: USER, caseId: caseId(N) });
      await flushTasks();
      await waitFor(() => expect(state.summaryReads).toBe(reads + 1));
      await settle();
      // 先頭の待ち手（S-17 の入口への要求）だけが投げる
      const unexpected = new TypeError("[UNIT_TEST]5518先頭の待ち手の想定外");
      vi.mocked(requestAccessLossReload).mockImplementationOnce(() => {
        throw unexpected;
      });
      state.response.release();
      await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
      await settle();
      expect(reported).toHaveBeenCalledTimes(1);
      expect(reported).toHaveBeenCalledWith(unexpected);
      expect(reloadPage).toHaveBeenCalledTimes(1);
      expect(noticeAfterReload(client)).toBe("lost");
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
      expect(holds.taken).toBe(holds.released);
    } finally {
      uninstallRelay();
    }
  });
});

// #151 再レビュー（1f93afbd）①：本人のアーカイブの応答を待つ間に、TODO の拒否 → 概要の 500 で「確かめられない」表示と再試行が出る
// （本人の結果待ちで読み込み直しは始まらず、覆いも出ない）。応答の前に再試行を2回押し、片方の確かめの文脈だけ世代を読めない。
// 二つの確かめが同じ取り直しの 404 を別々の根拠で扱い、見分けられない判定をすり替えて消すことがないようにする（二度押しは重ねない）
describe("#151 再レビュー（1f93afbd）実POST：本人の操作の結果待ちの間の、再試行の二度押し", () => {
  it.each([
    ["1回目の確かめの文脈で世代を読めない", 1, "lostDraftsRemain", 1, 1],
    ["2回目の押下の文脈で世代を読めない", 2, "lost", 0, 0],
  ] as const)(
    "#151 重大（%s）: 2回目の押下は進行中の確かめに重ねず、取り直しは1回で、見分けられない判定をすり替えない",
    async (_label, unreadableAt, expected, reports, keptDrafts) => {
      const reported = vi
        .spyOn(globalThis, "reportError")
        .mockImplementation(() => undefined);
      // 前の試験の報告の記録を持ち越さない
      reported.mockClear();
      onTestFinished(() => reported.mockRestore());
      const { state, todos } = world("failure");
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
          body: "[UNIT_TEST]5518の下書き",
          updatedAt: Date.now(),
        }),
      );
      const rendered = renderScreen();
      await screen.findByText(SECRET);
      await chooseCaseMenuItem(rendered.user, "アーカイブ");
      const dialog = await screen.findByRole("dialog", { name: DIALOG });
      await rendered.user.click(
        within(dialog).getByRole("button", { name: "アーカイブ" }),
      );
      // 概要：最初の確かめは 500、再試行の取り直しは門で止めて 404
      const retried = gateOf();
      const summary = { reads: 0 };
      server.use(
        http.get("/api/cases/:caseId", async () => {
          summary.reads += 1;
          if (summary.reads === 1)
            return apiErrorResponse(500, "INTERNAL_ERROR", "[UNIT_TEST]5518");
          await retried.promise;
          return apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
        }),
      );
      todos.failWith = {
        status: 403,
        code: "FORBIDDEN",
        message: "[UNIT_TEST]5518中身の403",
      };
      await rendered.client.invalidateQueries({
        queryKey: caseKeys.todos(USER, caseId(N)),
      });
      const retry = await screen.findByRole("button", { name: "再試行" });
      expect(summary.reads).toBe(1);
      const unexpected = new TypeError("[UNIT_TEST]5518世代の取得の想定外");
      const getItem = Storage.prototype.getItem;
      const generation = { armed: false, thrown: false };
      const spy = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation(function (this: Storage, key: string) {
          if (key === GENERATION_KEY && generation.armed) {
            generation.armed = false;
            generation.thrown = true;
            throw unexpected;
          }
          return getItem.call(this, key);
        });
      try {
        generation.armed = unreadableAt === 1;
        await rendered.user.click(retry);
        await waitFor(() => expect(summary.reads).toBe(2));
        generation.armed = unreadableAt === 2;
        await rendered.user.click(retry);
        await settle();
        // 2回目の押下は、進行中の確かめに重ねない（文脈の世代も読まない）
        expect(summary.reads).toBe(2);
        expect(generation.thrown).toBe(unreadableAt === 1);
        generation.armed = false;
      } finally {
        spy.mockRestore();
      }
      retried.release();
      await settle();
      expect(reloadPage).not.toHaveBeenCalled();
      state.response.release();
      await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
      await settle();
      expect(summary.reads).toBe(2);
      expect(reported).toHaveBeenCalledTimes(reports);
      expect(noticeAfterReload(rendered.client)).toBe(expected);
      expect(localStorage.getItem(DRAFT_KEY) !== null).toBe(keptDrafts === 1);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(
        keptDrafts === 1 ? 0 : 1,
      );
    },
  );
});
