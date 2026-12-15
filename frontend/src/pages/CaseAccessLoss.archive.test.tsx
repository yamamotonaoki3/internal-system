// #151（151-b）B-15・B-16・B-17：S-17 を開いたまま案件がアーカイブされたときの画面（useCaseAccessLoss の archived の答え）。
// 偽の時計でポーリングを進める。API は MSW。データはすべて架空（testuser_・[UNIT_TEST]）。
//   B-15：中身の取得が 403 → 概要の取り直しが archived: true を返したら、「この案件はアーカイブされました…」だけを出し、説明・TODO・やり取りを出さない。
//         資格を失ったのではないので、非公開の表示（「参加者だけが見られます」）にはしない。
//   B-16：その案件の部屋の下書き（端末の保存）は消さない（復元されたら続きから書ける）。
//   B-17：概要の取り直しが 404 だけのときは archived にしない（見つからない）。5xx のときは確かめられない表示（再試行）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "../features/auth";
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
import { server } from "../test/server";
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
}

async function waitForFullView() {
  await screen.findByText(SECRET);
  await screen.findAllByText(MESSAGE_TEXT);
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
  it("#151 B-15: 概要が archived を返したら、アーカイブの知らせだけを出し、説明・TODO・やり取りを出さない。非公開の表示にはしない", async () => {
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
    // B-16：下書きは消さない
    expect(localStorage.getItem(DRAFT_KEY)).toContain("151の下書きの文");
  });
});

describe("#151 B-17 archived でない失敗は、アーカイブの知らせにしない", () => {
  it("#151 B-17: 概要の取り直しが 404 だけなら、アーカイブの知らせを出さない", async () => {
    const todos = world();
    renderPage();
    await waitForFullView();
    archiveOnServer(todos, "notFound");
    await advance(POLL_MS);
    await waitFor(() => expect(screen.queryByText(SECRET)).toBeNull());
    expect(screen.queryByText(CASE_ARCHIVED_NOTICE)).toBeNull();
  });

  it("#151 B-17: 概要の取り直しが 5xx なら、確かめられない表示（再試行）で、アーカイブの知らせにしない", async () => {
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
