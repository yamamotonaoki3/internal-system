// #151（151-b）B-15・B-16・B-17：S-17 を開いたまま案件がアーカイブされたときの画面（useCaseAccessLoss の archived の答え）。
// 偽の時計でポーリングを進める。API は MSW。データはすべて架空（testuser_・[UNIT_TEST]）。
//   B-15：中身の取得が 403 → 概要の取り直しが archived: true を返したら、「この案件はアーカイブされました…」だけを出し、説明・TODO・やり取りを出さない。
//         資格を失ったのではないので、非公開の表示（「参加者だけが見られます」）にはしない。
//   B-15（続き）：開いているダイアログ（納期の変更）は閉じ、指名の候補・一覧の行（参加中・すべての案件）・TODO と詳細のキャッシュも取り除く。
//   B-15（下書き）：その案件の部屋の下書き（端末の保存）は消さない（復元されたら続きから書ける）。
//   B-16：確定の後に遅れて届いた書き込みの成功は、取り除いた中身（詳細・TODO）を取り直させない。
//   B-14：概要の取り直しが 404 だけのときは archived にしない（見つからない）。5xx のときは確かめられない表示（再試行）。
//   B-17：書き込み（納期の変更）が 404 になった後、概要の確かめ直しが archived のときだけ B-15 の扱い、概要も 404 なら B-14 の扱い（404 をアーカイブと決めつけない）。
//   （レビュー5回目 軽微1：以前は B-14 の内容を B-17 と書いていた。計画 #151 の B の表に合わせて直した）
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "../features/auth";
import { messageKeys } from "../features/messages";
import { caseKeys } from "../features/cases";
import { TEST_USER } from "../test/auth-handlers";
import {
  CASE_TEXTS,
  PARTICIPANT_CREATOR,
  caseDetail,
  caseId,
  caseRoomId,
  caseSummary,
  outsiderSummary,
} from "../test/case-handlers";
import { CASE_ARCHIVED_NOTICE } from "../features/cases/labels";
import { respondTodos, todoItem, todoTitle } from "../test/case-todo-handlers";
import { apiErrorResponse, message } from "../test/message-handlers";
import { chooseCaseMenuItem } from "../test/case-manage-menu";
import { server } from "../test/server";
import { requestAccessLossReload } from "../features/access-loss/reload-after-access-loss";
import { CaseDetailPage } from "./CaseDetailPage";

const N = 351;
const POLL_MS = 2_000;
const SECRET = "[UNIT_TEST]151アーカイブされると見えなくなる説明";
const MESSAGE_TEXT = "[UNIT_TEST]151やり取りの本文";
const DRAFT_KEY = `internal-system:draft:v1:${TEST_USER.id}:room:${caseRoomId(N)}`;

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

type Summary = "participant" | "archived" | "notFound" | "serverError";

const state: { summary: Summary } = { summary: "participant" };

function world() {
  state.summary = "participant";
  const todos = respondTodos([todoItem(1)]);
  const parent = message(1, { roomId: caseRoomId(N), body: MESSAGE_TEXT });
  server.use(
    http.get("/api/cases/:caseId", () => {
      switch (state.summary) {
        case "participant":
          return HttpResponse.json(caseSummary(N));
        case "archived":
          return HttpResponse.json({
            ...outsiderSummary(N, { canManage: true }),
            archived: true,
          });
        case "notFound":
          return apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
        case "serverError":
          return apiErrorResponse(
            500,
            "INTERNAL_ERROR",
            "サーバーでエラーが発生しました",
          );
      }
    }),
    http.get("/api/cases/:caseId/detail", () =>
      state.summary === "participant"
        ? HttpResponse.json(
            caseDetail(N, {
              description: SECRET,
              participants: [PARTICIPANT_CREATOR],
            }),
          )
        : apiErrorResponse(403, "FORBIDDEN", CASE_TEXTS.participantsOnly),
    ),
    http.get("/api/rooms/:roomId/messages", ({ request }) => {
      if (state.summary !== "participant")
        return apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
      const after = new URL(request.url).searchParams.get("after");
      return HttpResponse.json({
        items: after === null ? [parent] : [],
        nextCursor: null,
        hasMore: false,
      });
    }),
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  return todos;
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  const session = {
    user: TEST_USER,
    mustChangePassword: false,
    reauthenticatedAt: null,
    permissions: [],
  };
  client.setQueryData(authKeys.session, session);
  server.use(http.get("/api/auth/session", () => HttpResponse.json(session)));
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/cases/${caseId(N)}`]}>
        <Routes>
          <Route path="/cases/:caseId" element={<CaseDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client };
}

async function waitForFullView() {
  await screen.findByText(SECRET);
  await screen.findAllByText(MESSAGE_TEXT);
}

/** 納期の変更のダイアログで、未来の日付を入れてから保存する（空のままだと入力の誤りで止まり、送られない） */
async function saveDueDate(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
) {
  fireEvent.change(within(dialog).getByLabelText("納期"), {
    target: { value: "2099-12-24" },
  });
  await user.click(within(dialog).getByRole("button", { name: "保存する" }));
}

function archiveOnServer(todos: ReturnType<typeof world>, to: Summary) {
  state.summary = to;
  todos.failWith = {
    status: 403,
    code: "FORBIDDEN",
    message: CASE_TEXTS.participantsOnly,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("#151 B-15・B-16 開いたままアーカイブされた", () => {
  it("#151 AC-13 B-15（下書き）: 概要が archived を返したら、アーカイブの知らせだけを出し、説明・TODO・やり取りを出さない。非公開の表示にはしない。下書きは消さない", async () => {
    const todos = world();
    // 開く前に置く（開いた後に置くと、入力欄が空の状態で上書きしうる）
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        body: "[UNIT_TEST]151の下書きの文",
        updatedAt: Date.now(),
      }),
    );
    renderPage();
    await waitForFullView();
    expect(localStorage.getItem(DRAFT_KEY), "before").not.toBeNull();
    archiveOnServer(todos, "archived");
    await advance(POLL_MS);
    expect(await screen.findByText(CASE_ARCHIVED_NOTICE)).toBeTruthy();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(screen.queryByText(todoTitle(1))).toBeNull();
    expect(screen.queryAllByText(MESSAGE_TEXT)).toEqual([]);
    expect(screen.queryByText(CASE_TEXTS.participantsOnly)).toBeNull();
    // 下書きは消さない
    expect(localStorage.getItem(DRAFT_KEY)).toContain("151の下書きの文");
  });
});

describe("#151 AC-13 B-15（続き）・B-16 アーカイブの確定で、開いているダイアログと取り除いた中身", () => {
  const MENTION_KEY = [
    ...messageKeys.roomMentionCandidates(caseRoomId(N)),
    "ab",
  ];

  async function openDueDate(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: "納期を変更" }));
    return screen.findByRole("dialog", { name: "納期の変更" });
  }

  it("#151 AC-13 B-15（続き）: 納期の変更のダイアログを開いたまま archived を受けると閉じ、指名の候補・一覧の行・TODO・詳細のキャッシュも取り除く", async () => {
    const todos = world();
    const { client } = renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await waitForFullView();
    client.setQueryData(MENTION_KEY, { items: [] });
    for (const scope of ["joined", "all"] as const)
      client.setQueryData(caseKeys.list(TEST_USER.id, scope, "active"), {
        pages: [{ items: [caseSummary(N)], nextCursor: null }],
        pageParams: [null],
      });
    await openDueDate(user);
    archiveOnServer(todos, "archived");
    await advance(POLL_MS);
    expect(await screen.findByText(CASE_ARCHIVED_NOTICE)).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "納期の変更" })).toBeNull();
    expect(client.getQueryData(MENTION_KEY)).toBeUndefined();
    expect(
      client.getQueryData(caseKeys.detail(TEST_USER.id, caseId(N))),
    ).toBeUndefined();
    expect(
      client.getQueryData(caseKeys.todos(TEST_USER.id, caseId(N))),
    ).toBeUndefined();
    for (const scope of ["joined", "all"] as const) {
      const listed = client.getQueryData<{ pages: { items: unknown[] }[] }>(
        caseKeys.list(TEST_USER.id, scope, "active"),
      );
      expect(
        listed?.pages.flatMap((page) => page.items),
        scope,
      ).toEqual([]);
    }
  });

  it("#151 AC-13 B-16: 確定の後に遅れて届いた書き込みの成功は、取り除いた詳細・TODO を取り直させない", async () => {
    const todos = world();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    let patched = 0;
    server.use(
      http.patch("/api/cases/:caseId/due-date", async () => {
        patched += 1;
        await gate;
        return HttpResponse.json({ caseId: caseId(N), dueDate: "2026-12-24" });
      }),
    );
    const { client } = renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await waitForFullView();
    const dialog = await openDueDate(user);
    await saveDueDate(user, dialog);
    // 書き込みが送られて、応答が保留になっていること（レビュー5回目 軽微1：以前は日付が空で送られていなかった）
    await waitFor(() => expect(patched).toBe(1));
    archiveOnServer(todos, "archived");
    await advance(POLL_MS);
    expect(await screen.findByText(CASE_ARCHIVED_NOTICE)).toBeTruthy();
    server.use(
      http.get("/api/cases/:caseId/detail", () => {
        reads += 1;
        return apiErrorResponse(403, "FORBIDDEN", CASE_TEXTS.participantsOnly);
      }),
    );
    release();
    await advance(POLL_MS * 2);
    expect(reads).toBe(0);
    expect(
      client.getQueryData(caseKeys.detail(TEST_USER.id, caseId(N))),
    ).toBeUndefined();
    expect(
      client.getQueryData(caseKeys.todos(TEST_USER.id, caseId(N))),
    ).toBeUndefined();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(screen.getByText(CASE_ARCHIVED_NOTICE)).toBeTruthy();
  });
});

describe("#151 AC-13 B-15（編集）・B-16（取得）確定の前に始まったものの扱い（レビュー2回目 N2）", () => {
  // 中身の取得の 403 を経ず、概要の取り直しだけで archived を受ける（403 の経路の後始末でも閉じるため、分けて確かめる）。
  // 知らせに置き換わるだけではダイアログの開閉の状態は残るので、参加者の表示に戻して、出直さないことを確かめる（レビュー3回目 U1）
  async function archiveThenRestore(client: QueryClient) {
    const key = caseKeys.summary(TEST_USER.id, caseId(N));
    state.summary = "archived";
    await client.invalidateQueries({ queryKey: key });
    expect(await screen.findByText(CASE_ARCHIVED_NOTICE)).toBeTruthy();
    state.summary = "participant";
    await client.invalidateQueries({ queryKey: key });
    await screen.findByText(SECRET);
  }

  it("#151 AC-13 B-15（編集）: 内容の編集のダイアログ（K16）を開いたまま archived を受けると閉じ、表示が戻っても入力ごと出直さない", async () => {
    world();
    const { client } = renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await waitForFullView();
    await chooseCaseMenuItem(user, "内容を編集");
    await screen.findByRole("dialog", { name: "案件の内容の編集" });
    await archiveThenRestore(client);
    expect(
      screen.queryByRole("dialog", { name: "案件の内容の編集" }),
    ).toBeNull();
  });

  it("#151 AC-13 B-15（編集）: 納期の変更のダイアログを開いたまま archived を受けると閉じ、表示が戻っても出直さない", async () => {
    world();
    const { client } = renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await waitForFullView();
    await user.click(await screen.findByRole("button", { name: "納期を変更" }));
    await screen.findByRole("dialog", { name: "納期の変更" });
    await archiveThenRestore(client);
    expect(screen.queryByRole("dialog", { name: "納期の変更" })).toBeNull();
  });

  it("#151 AC-13 B-16（取得）: 確定の前に始まった詳細・TODO の取得が、確定の後に遅れて成功しても、キャッシュに戻らず、描かれない", async () => {
    const todos = world();
    const { client } = renderPage();
    await waitForFullView();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // 確定の前に始まって、止まっている取得（返すときは成功の本文）
    let detailHeld = false;
    const todoReads = todos.requests.length;
    todos.hold = gate;
    server.use(
      http.get("/api/cases/:caseId/detail", async () => {
        detailHeld = true;
        await gate;
        return HttpResponse.json(
          caseDetail(N, {
            description: SECRET,
            participants: [PARTICIPANT_CREATOR],
          }),
        );
      }),
    );
    void client.invalidateQueries({
      queryKey: caseKeys.detail(TEST_USER.id, caseId(N)),
    });
    void client.invalidateQueries({
      queryKey: caseKeys.todos(TEST_USER.id, caseId(N)),
    });
    // 両方の取得が保留になってから確定させる
    await waitFor(() => {
      expect(detailHeld).toBe(true);
      expect(todos.requests.length).toBeGreaterThan(todoReads);
    });
    // 確定（概要が archived を返す）
    state.summary = "archived";
    await client.invalidateQueries({
      queryKey: caseKeys.summary(TEST_USER.id, caseId(N)),
    });
    expect(await screen.findByText(CASE_ARCHIVED_NOTICE)).toBeTruthy();
    release();
    await advance(POLL_MS);
    expect(
      client.getQueryData(caseKeys.detail(TEST_USER.id, caseId(N))),
    ).toBeUndefined();
    expect(
      client.getQueryData(caseKeys.todos(TEST_USER.id, caseId(N))),
    ).toBeUndefined();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(screen.queryByText(todoTitle(1))).toBeNull();
  });
});

describe("#151 AC-13 B-14 archived でない失敗は、アーカイブの知らせにしない", () => {
  it("#151 AC-13 B-14: 概要の取り直しが 404 だけなら、アーカイブの知らせを出さない", async () => {
    const todos = world();
    renderPage();
    await waitForFullView();
    archiveOnServer(todos, "notFound");
    await advance(POLL_MS);
    await waitFor(() => expect(screen.queryByText(SECRET)).toBeNull());
    expect(screen.queryByText(CASE_ARCHIVED_NOTICE)).toBeNull();
  });

  it("#151 AC-13 B-14: 概要の取り直しが 5xx なら、確かめられない表示（再試行）で、アーカイブの知らせにしない", async () => {
    const todos = world();
    renderPage();
    await waitForFullView();
    archiveOnServer(todos, "serverError");
    await advance(POLL_MS);
    expect(
      await screen.findByText("案件の情報を確かめられませんでした"),
    ).toBeTruthy();
    expect(screen.queryByText(CASE_ARCHIVED_NOTICE)).toBeNull();
  });
});

describe("#151 AC-13 B-17 書き込みの 404 の後は、概要の確かめ直しの答えで分ける（取得の拒否とは別の経路）", () => {
  /** 納期の変更を送ると、サーバーは 404（アーカイブ後の書き込みはすべて 404）。概要の答えだけを切り替え、中身の取得は成功のままにする */
  async function writeRejectedWith(summary: "archived" | "notFound") {
    world();
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        body: "[UNIT_TEST]151B17の下書き",
        updatedAt: Date.now(),
      }),
    );
    let writes = 0;
    let summaryReads = 0;
    const { client } = renderPage();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await waitForFullView();
    vi.mocked(requestAccessLossReload).mockClear();
    server.use(
      http.patch("/api/cases/:caseId/due-date", () => {
        writes += 1;
        return apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
      }),
      http.get("/api/cases/:caseId", () => {
        summaryReads += 1;
        return summary === "archived"
          ? HttpResponse.json({
              ...outsiderSummary(N, { canManage: true }),
              archived: true,
            })
          : apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
      }),
    );
    await user.click(await screen.findByRole("button", { name: "納期を変更" }));
    const dialog = await screen.findByRole("dialog", { name: "納期の変更" });
    await saveDueDate(user, dialog);
    await waitFor(() => expect(writes).toBe(1));
    await waitFor(() => expect(summaryReads).toBeGreaterThan(0));
    return { client };
  }

  it("#151 AC-13 B-17: 概要が archived なら、アーカイブの知らせを出し、中身を消す。読み込み直さず、下書きは消さない（B-15）", async () => {
    const { client } = await writeRejectedWith("archived");
    expect(await screen.findByText(CASE_ARCHIVED_NOTICE)).toBeTruthy();
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(
      client.getQueryData(caseKeys.detail(TEST_USER.id, caseId(N))),
    ).toBeUndefined();
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT_KEY)).toContain("B17の下書き");
  });

  it("#151 AC-13 B-17: 概要も 404 なら、アーカイブの知らせは出さず、見つからない流れ（中身を消して読み込み直す）にする（B-14）", async () => {
    const { client } = await writeRejectedWith("notFound");
    await waitFor(() => expect(screen.queryByText(SECRET)).toBeNull());
    await waitFor(() => expect(requestAccessLossReload).toHaveBeenCalled());
    expect(screen.queryByText(CASE_ARCHIVED_NOTICE)).toBeNull();
    expect(
      client.getQueryData(caseKeys.detail(TEST_USER.id, caseId(N))),
    ).toBeUndefined();
  });
});
