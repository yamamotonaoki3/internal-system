// #151（151-b）PR レビュー 2 回目の直し（S2・S3）：本人のアーカイブと、その応答より先に届く 404・取得の遅れ。API は MSW。データはすべて架空（[UNIT_TEST]）。
//   S2：本人の成功で、概要・詳細を取り消して捨てる。同じ案件を開き直しても前の件名・番号を描かない。成功の前に始まった取得が遅れて成功しても戻らない。
//   S3：POST の確定と応答を分けて保留し、保留中に TODO・概要が 404 になる。(a) 後から成功 → 下書きが残り、読み込み直しが無い。(b) 後から失敗 → 通常の喪失の扱い。
//       中身は、どちらも 404 の時点で隠れる。
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse, delay } from "msw";
import { Link, MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestAccessLossReload } from "../features/access-loss/reload-after-access-loss";
import { authKeys } from "../features/auth";
import { ReauthProvider } from "../features/auth/ReauthProvider";
import { caseKeys } from "../features/cases";
import {
  OWN_ARCHIVE_VERDICT_TIMEOUT_MS,
  afterOwnArchive,
} from "../features/cases/case-own-archive";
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
import { apiErrorResponse, message } from "../test/message-handlers";
import { server } from "../test/server";
import { CaseDetailPage } from "./CaseDetailPage";

// 読み込み直しの要求は、呼ばれたかだけを見る（実際には文書を読み込み直さない）
vi.mock(
  "../features/access-loss/reload-after-access-loss",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    requestAccessLossReload: vi.fn(() => Promise.resolve()),
  }),
);

const N = 191;
const DIALOG = /をアーカイブしますか/;
const USER = TEST_USER.id;
const DRAFT_KEY = `internal-system:draft:v1:${USER}:room:${caseRoomId(N)}`;
const TITLE = caseSummary(N).title;
const SECRET = "[UNIT_TEST]151競合の説明";

type World = {
  /** サーバーでアーカイブが確定した（概要・詳細・TODO・部屋は 404 になる） */
  archived: boolean;
  /** アーカイブの応答を止める関門（開けるまで返さない）。確定は応答より先に行う */
  gate: Promise<void> | null;
  /** 応答の結果 */
  outcome: "success" | "failure";
  /** 概要の取得を止める関門（開けるまで返さない）。開けると、止めた時点の本文を返す */
  summaryGate: Promise<void> | null;
  /** 概要の取得を永遠に返さない */
  summaryHang: boolean;
  /** 概要の取得の回数 */
  summaryReads: number;
};

const state: World = {
  archived: false,
  gate: null,
  outcome: "success",
  summaryGate: null,
  summaryHang: false,
  summaryReads: 0,
};

function world(opened: Partial<World> = {}) {
  Object.assign(state, {
    archived: false,
    gate: null,
    outcome: "success",
    summaryGate: null,
    summaryHang: false,
    summaryReads: 0,
    ...opened,
  });
  const todos = respondTodos([todoItem(1)]);
  const parent = message(1, {
    roomId: caseRoomId(N),
    body: "[UNIT_TEST]151本文",
  });
  const notFound = () =>
    apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.summaryReads += 1;
      const body = caseSummary(N, { canManage: true });
      // 答えは要求を受けた時点の状態で決まる（確定の前に始まった取得は、遅れて返っても 200）
      const archived = state.archived;
      if (state.summaryHang) await delay("infinite");
      if (state.summaryGate !== null) await state.summaryGate;
      return archived ? notFound() : HttpResponse.json(body);
    }),
    http.get("/api/cases/:caseId/detail", () =>
      state.archived
        ? notFound()
        : HttpResponse.json(
            caseDetail(N, {
              description: SECRET,
              participants: [PARTICIPANT_CREATOR],
            }),
          ),
    ),
    http.get("/api/rooms/:roomId/messages", () =>
      state.archived
        ? notFound()
        : HttpResponse.json({
            items: [parent],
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
      // サーバーの確定は、応答より先
      if (state.outcome === "success") state.archived = true;
      await state.gate;
      return state.outcome === "success"
        ? HttpResponse.json({
            id: caseId(N),
            archivedAt: "2026-11-18T00:00:00.000Z",
          })
        : apiErrorResponse(500, "INTERNAL_ERROR", "エラー");
    }),
  );
  return todos;
}

function Layout() {
  return (
    <>
      <Link to={`/cases/${caseId(N)}`}>同じ案件を開く</Link>
      <Link to="/elsewhere">ほかの画面へ</Link>
      <Outlet />
    </>
  );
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
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/cases/${caseId(N)}`]}>
        <ReauthProvider>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/cases/:caseId" element={<CaseDetailPage />} />
              <Route path="/cases" element={<p>案件の一覧の画面</p>} />
              <Route path="/elsewhere" element={<p>ほかの画面</p>} />
            </Route>
          </Routes>
        </ReauthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, user };
}

async function archiveFromScreen(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText(SECRET);
  await chooseCaseMenuItem(user, "アーカイブ");
  const dialog = await screen.findByRole("dialog", { name: DIALOG });
  await user.click(within(dialog).getByRole("button", { name: "アーカイブ" }));
}

function gateOf() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(requestAccessLossReload).mockClear();
});
afterEach(() => {
  state.gate = null;
  state.summaryGate = null;
});

describe("#151 AC-13 S2 本人の成功の後、同じ案件を開き直しても前の件名・番号を描かない", () => {
  it("#151 AC-13 S2: 成功で、概要・詳細をキャッシュから捨てる。開き直して概要の取得が保留でも、前の件名・案件番号は出ない", async () => {
    world();
    const { client, user } = renderScreen();
    await archiveFromScreen(user);
    await screen.findByText("案件の一覧の画面");
    expect(
      client.getQueryData(caseKeys.summary(USER, caseId(N))),
    ).toBeUndefined();
    expect(
      client.getQueryData(caseKeys.detail(USER, caseId(N))),
    ).toBeUndefined();
    // 開き直す：概要の取得は返らない
    state.summaryHang = true;
    await user.click(screen.getByRole("link", { name: "同じ案件を開く" }));
    await waitFor(() => expect(state.summaryReads).toBeGreaterThan(1));
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.queryByText(caseSummary(N).caseNumber)).toBeNull();
  });

  it("#151 AC-13 S2: 成功の前に始まった概要の取得が、成功の後に遅れて成功しても、キャッシュに戻らない", async () => {
    const summary = gateOf();
    world();
    const { client, user } = renderScreen();
    await screen.findByText(SECRET);
    // 取得の途中（応答は止める。確定の前に受けた要求なので、返すときは 200 の本文を返す）
    state.summaryGate = summary.gate;
    const reading = client.invalidateQueries({
      queryKey: caseKeys.summary(USER, caseId(N)),
    });
    await waitFor(() => expect(state.summaryReads).toBeGreaterThan(1));
    state.archived = false;
    await chooseCaseMenuItem(user, "アーカイブ");
    const dialog = await screen.findByRole("dialog", { name: DIALOG });
    await user.click(
      within(dialog).getByRole("button", { name: "アーカイブ" }),
    );
    await screen.findByText("案件の一覧の画面");
    // サーバー側は確定済みだが、止めておいた取得は、確定の前の本文を返す
    summary.release();
    await reading;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      client.getQueryData(caseKeys.summary(USER, caseId(N))),
    ).toBeUndefined();
  });
});

describe("#151 AC-13 T1 本人の成功は、一覧の取り直しを待たずに、その場で前の件名・番号を消す", () => {
  it("#151 AC-13 T1: 一覧の初回の取得・取り直しが返らなくても、概要・詳細はその場で捨て、一覧へ移る", async () => {
    world();
    const { client, user } = renderScreen();
    await screen.findByText(SECRET);
    // サイドバーの初回の取得が返らないまま（データのない、表示中の一覧）
    const observer = new QueryObserver(client, {
      queryKey: caseKeys.list(USER, "joined", "active"),
      queryFn: () => new Promise<never>(() => {}),
    });
    const stop = observer.subscribe(() => {});
    await archiveFromScreen(user);
    await screen.findByText("案件の一覧の画面");
    expect(
      client.getQueryData(caseKeys.summary(USER, caseId(N))),
    ).toBeUndefined();
    expect(
      client.getQueryData(caseKeys.detail(USER, caseId(N))),
    ).toBeUndefined();
    stop();
  });

  it("#151 AC-13 T1: 応答の前に離れて同じ案件を開き直した表示にも、成功で前の件名・番号が残らない", async () => {
    const response = gateOf();
    world({ gate: response.gate });
    const { user } = renderScreen();
    await archiveFromScreen(user);
    // 開き直した画面の概要の取り直しは返らない（前のキャッシュが描かれる）
    state.summaryHang = true;
    await user.click(screen.getByRole("link", { name: "ほかの画面へ" }));
    await screen.findByText("ほかの画面");
    await user.click(screen.getByRole("link", { name: "同じ案件を開く" }));
    await screen.findByText(TITLE);
    response.release();
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    expect(screen.queryByText(caseSummary(N).caseNumber)).toBeNull();
  });
});

describe("#151 AC-13 T2 成功の後に、その案件の参加者に戻ってから外されたら、通常の喪失の扱い", () => {
  it("#151 AC-13 T2: 画面の外で参加者の概要が入った後に開いた画面でも、取得が参加者で返れば、その後の 404 は読み込み直す", async () => {
    world();
    const { client, user } = renderScreen();
    await archiveFromScreen(user);
    await screen.findByText("案件の一覧の画面");
    state.archived = false;
    // 画面の外の取得で、参加者の概要がキャッシュに入った（開いた画面は、初めから参加者で、参加の期間は進まない）
    client.setQueryData(
      caseKeys.summary(USER, caseId(N)),
      caseSummary(N, { canManage: true }),
    );
    await user.click(screen.getByRole("link", { name: "同じ案件を開く" }));
    await screen.findByText(SECRET);
    await client.invalidateQueries({
      queryKey: caseKeys.summary(USER, caseId(N)),
    });
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    state.archived = true;
    await client.invalidateQueries({
      queryKey: caseKeys.summary(USER, caseId(N)),
    });
    await waitFor(() => expect(requestAccessLossReload).toHaveBeenCalled());
  });

  it("#151 AC-13 T2: 成功の後に概要が参加者で返り（復元）、その後に 404 になったら、読み込み直しを求める", async () => {
    world();
    const { client, user } = renderScreen();
    await archiveFromScreen(user);
    await screen.findByText("案件の一覧の画面");
    state.archived = false;
    await user.click(screen.getByRole("link", { name: "同じ案件を開く" }));
    await screen.findByText(SECRET);
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    state.archived = true;
    await client.invalidateQueries({
      queryKey: caseKeys.summary(USER, caseId(N)),
    });
    await waitFor(() => expect(requestAccessLossReload).toHaveBeenCalled());
  });
});

describe("#151 AC-13 S3 成功の後の取り直しと記録", () => {
  it("#151 AC-13 S3: 成功は本人の操作の記録にも知らせる（待ち時間の後も、喪失の処理は行わない）。通知・未読は古い印を付け、ほかのキャッシュには触れず、ほかの案件は取り直さない", async () => {
    world();
    const { client, user } = renderScreen();
    let otherReads = 0;
    const observer = new QueryObserver(client, {
      queryKey: caseKeys.detail(USER, "01JTEOTHERCASE000000000000"),
      queryFn: async () => (otherReads += 1),
    });
    const stop = observer.subscribe(() => {});
    await waitFor(() => expect(otherReads).toBe(1));
    const keys = [
      ["notifications", "testuser_marker"],
      ["unread", "testuser_marker"],
      ["testuser_unrelated"],
    ];
    for (const key of keys) client.setQueryData(key, 1);
    await archiveFromScreen(user);
    await screen.findByText("案件の一覧の画面");
    const stale = keys.map((key) => client.getQueryState(key)?.isInvalidated);
    expect(stale).toEqual([true, true, false]);
    expect(otherReads).toBe(1);
    stop();
    vi.useFakeTimers();
    try {
      const run = vi.fn();
      afterOwnArchive(client, USER, caseId(N), run);
      vi.advanceTimersByTime(OWN_ARCHIVE_VERDICT_TIMEOUT_MS + 1);
      expect(run).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("#151 AC-13 S3 応答より先に 404 が届いても、本人の操作の結果を照合してから戻せない処理をする", () => {
  async function pending404(
    outcome: "success" | "failure",
  ): Promise<ReturnType<typeof renderScreen> & { release: () => void }> {
    const response = gateOf();
    const todos = world({ gate: response.gate, outcome });
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: "[UNIT_TEST]151の下書き", updatedAt: Date.now() }),
    );
    const rendered = renderScreen();
    await archiveFromScreen(rendered.user);
    // POST の確定（応答はまだ）。サーバーでは確定した前提で、成功なら中身が 404、失敗でも中身が 404（別の理由で外された）
    state.archived = true;
    todos.failWith = {
      status: 404,
      code: "NOT_FOUND",
      message: CASE_TEXTS.notFound,
    };
    await rendered.client.invalidateQueries({
      queryKey: caseKeys.todos(USER, caseId(N)),
    });
    await rendered.client.invalidateQueries({
      queryKey: caseKeys.summary(USER, caseId(N)),
    });
    return { ...rendered, release: response.release };
  }

  it("#151 AC-13 S3(a):保留中に TODO・概要が 404 になると中身は隠れるが、下書きは残り、読み込み直しも求めない。後から成功しても同じ", async () => {
    const { release } = await pending404("success");
    await waitFor(() => expect(screen.queryByText(SECRET)).toBeNull());
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT_KEY)).toContain("151の下書き");
    release();
    await screen.findByText("案件の一覧の画面");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT_KEY)).toContain("151の下書き");
  });

  it("#151 AC-13 S3(b):保留中に 404 になった後で、本人の操作が失敗したら、通常の喪失の扱い（読み込み直しを求め、その部屋の下書きを消す）", async () => {
    const { release } = await pending404("failure");
    await waitFor(() => expect(screen.queryByText(SECRET)).toBeNull());
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT_KEY)).not.toBeNull();
    release();
    await waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).toBeNull());
    expect(requestAccessLossReload).toHaveBeenCalled();
  });
});

// #151（レビュー5回目 ②）：本人のアーカイブの POST の応答を待つ間に、ログインし直した後で、遅れて成功が届いたとき。
// アーカイブはサーバーで確定しているので、その案件の中身を捨てるのは正しい。確かめるのは、新しいセッションの下書きを消さないこと、
// 新しいセッションで開いている画面を一覧へ移さないこと、前の件名・本文を描き直さないこと。
// 別のタブのログインし直しは、保存先の世代の書き換えで表す。同じタブのログアウトは、キャッシュを空にしてセッションを書き直すことで表す。
describe("#151 レビュー5回目 ② ログインし直した後に届いた、本人のアーカイブの遅い成功", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";
  const NEW_DRAFT = "[UNIT_TEST]151新しいセッションの下書き";
  const saveNewDraft = () =>
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: NEW_DRAFT, updatedAt: Date.now() }),
    );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

  it("#151 ②: 別のタブで同じ利用者がログインし直し、新しい下書きを書いた後に成功が届いても、下書きを消さず、別の画面を移さず、前の件名・本文を描かない", async () => {
    world();
    const { gate, release } = gateOf();
    state.gate = gate;
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const { user } = renderScreen();
    await archiveFromScreen(user);
    await user.click(screen.getByRole("link", { name: "ほかの画面へ" }));
    await screen.findByText("ほかの画面");
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveNewDraft();
    release();
    await settle();
    expect(localStorage.getItem(DRAFT_KEY)).toContain(NEW_DRAFT);
    expect(screen.getByText("ほかの画面")).toBeTruthy();
    expect(screen.queryByText("案件の一覧の画面")).toBeNull();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(requestAccessLossReload).not.toHaveBeenCalled();
  });

  it.each([
    ["ほかの画面にいる", "ほかの画面へ"],
    ["同じ案件を開き直している", "同じ案件を開く"],
  ] as const)(
    "#151 ②: 同じタブでログアウトして同じ利用者でログインし直し、%sときに成功が届いても、その画面を一覧へ移さず、新しい下書きを消さず、前の件名・本文を描かない",
    async (_where, link) => {
      world();
      const { gate, release } = gateOf();
      state.gate = gate;
      const { client, user } = renderScreen();
      await archiveFromScreen(user);
      await user.click(screen.getByRole("link", { name: "ほかの画面へ" }));
      await screen.findByText("ほかの画面");
      // ログアウト（キャッシュを空にする）→ 同じ利用者でログインし直す（世代を新しくし、セッションを書く）
      client.clear();
      localStorage.setItem(GENERATION_KEY, "unit-test-generation-relogin");
      client.setQueryData(authKeys.session, {
        user: TEST_USER,
        mustChangePassword: false,
        reauthenticatedAt: null,
        permissions: [],
      });
      saveNewDraft();
      if (link === "同じ案件を開く") {
        await user.click(screen.getByRole("link", { name: link }));
        // 開き直した画面は、確定済みのサーバーから 404 を受ける
        await waitFor(() => expect(state.summaryReads).toBeGreaterThan(1));
      }
      release();
      await settle();
      expect(localStorage.getItem(DRAFT_KEY)).toContain(NEW_DRAFT);
      expect(screen.queryByText("案件の一覧の画面")).toBeNull();
      if (link === "ほかの画面へ")
        expect(screen.getByText("ほかの画面")).toBeTruthy();
      expect(screen.queryByText(SECRET)).toBeNull();
      expect(screen.queryByText(TITLE)).toBeNull();
    },
  );
});
