// #151（151-b）PR レビュー 4 回目 R2：本人のアーカイブの成功で「戻る」の覆いを外すとき、外した最初の時点に、前の件名・案件番号・本文を見せない。
// 実際の境界（AccessLossBoundary）・S-17（CaseDetailPage）・サイドバー（CaseSidebarSection）を描き、守りは main.tsx と同じ組み立て（page-restore-harness）。
// 本人の POST の応答と、表示の反映（Query の通知の配布。notifyManager の予定）を、それぞれ別に保留する。
// 覆いを外した瞬間は、包みの hidden を外す呼び出しの中で、包みの文字を記録して確かめる（後の描画で消えたことでは合格にしない）。
// API は MSW。データはすべて架空（[UNIT_TEST]）。
import { notifyManager } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestAccessLossReload } from "../features/access-loss/reload-after-access-loss";
import { authKeys } from "../features/auth";
import { ReauthProvider } from "../features/auth/ReauthProvider";
import { CaseSidebarSection } from "../features/cases/components/CaseSidebarSection";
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
import {
  firePageHide,
  firePageShow,
  gate,
  installRestoreGuardLikeMain,
  newRestoreClient,
  renderInBoundary,
  wrapperOf,
} from "../test/page-restore-harness";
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

const N = 1514;
const USER = TEST_USER.id;
const CASE = caseId(N);
const ROOM = caseRoomId(N);
const DRAFT_KEY = `internal-system:draft:v1:${USER}:room:${ROOM}`;
const TITLE = caseSummary(N).title;
const CASE_NUMBER = caseSummary(N).caseNumber;
const SECRET = "[UNIT_TEST]151復元の説明";
const DIALOG = /をアーカイブしますか/;

const session = () => ({
  user: TEST_USER,
  mustChangePassword: false,
  reauthenticatedAt: new Date().toISOString(),
  permissions: [],
});

/** サーバーの状態。アーカイブの確定は、応答より先 */
const server151 = { archived: false, summaryReads: 0 };

function world(response: Promise<void>) {
  server151.archived = false;
  server151.summaryReads = 0;
  respondTodos([todoItem(1)]);
  const notFound = () =>
    apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
  server.use(
    http.get("/api/auth/session", () => HttpResponse.json(session())),
    http.get("/api/cases/:caseId", () => {
      server151.summaryReads += 1;
      return server151.archived
        ? notFound()
        : HttpResponse.json(caseSummary(N, { canManage: true }));
    }),
    http.get("/api/cases/:caseId/detail", () =>
      server151.archived
        ? notFound()
        : HttpResponse.json(
            caseDetail(N, {
              description: SECRET,
              participants: [PARTICIPANT_CREATOR],
            }),
          ),
    ),
    http.get("/api/rooms/:roomId/messages", () =>
      server151.archived
        ? notFound()
        : HttpResponse.json({
            items: [message(1, { roomId: ROOM, body: "[UNIT_TEST]151本文" })],
            nextCursor: null,
            hasMore: false,
          }),
    ),
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
    http.get("/api/cases", () =>
      HttpResponse.json({
        items: server151.archived ? [] : [caseSummary(N, { canManage: true })],
        nextCursor: null,
      }),
    ),
    http.post("/api/cases/:caseId/delete", async () => {
      server151.archived = true;
      await response;
      return HttpResponse.json({
        id: CASE,
        archivedAt: "2026-11-18T00:00:00.000Z",
      });
    }),
  );
}

function Layout() {
  return (
    <>
      <nav aria-label="サイドバー">
        <CaseSidebarSection linkClassName={() => ""} />
      </nav>
      <Outlet />
    </>
  );
}

function renderScreen() {
  const client = newRestoreClient();
  client.setQueryData(authKeys.session, session());
  installRestoreGuardLikeMain(client);
  renderInBoundary(
    client,
    <MemoryRouter initialEntries={[`/cases/${CASE}`]}>
      <ReauthProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/cases/:caseId" element={<CaseDetailPage />} />
            <Route path="/cases" element={<p>案件の一覧の画面</p>} />
          </Route>
        </Routes>
      </ReauthProvider>
    </MemoryRouter>,
  );
  return { client, user: userEvent.setup() };
}

/** 包みの hidden が外れた最初の時点の、包みの文字（外す呼び出しの中で記録する） */
function recordFirstUncover(wrapper: HTMLElement): { text: string | null } {
  const first: { text: string | null } = { text: null };
  const remove = wrapper.removeAttribute.bind(wrapper);
  // この要素だけの差し替え（要素は各テストの描画で作り直される）
  Object.defineProperty(wrapper, "removeAttribute", {
    configurable: true,
    value: (name: string): void => {
      if (
        name === "hidden" &&
        wrapper.hasAttribute("hidden") &&
        first.text === null
      )
        first.text = wrapper.textContent;
      remove(name);
    },
  });
  return first;
}

/** 表示の反映を保留する：Query の通知の配布を、手で流すまで溜める */
function holdQueryNotifications() {
  const held: (() => void)[] = [];
  notifyManager.setScheduler((callback) => {
    held.push(callback);
  });
  return {
    held,
    flush: () => {
      notifyManager.setScheduler((callback) => {
        setTimeout(callback, 0);
      });
      for (const callback of held.splice(0)) callback();
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(requestAccessLossReload).mockClear();
});
afterEach(() => {
  notifyManager.setScheduler((callback) => {
    setTimeout(callback, 0);
  });
});

describe("#151 AC-13 R2 本人の成功で「戻る」の覆いを外す最初の時点に、前の件名・番号・本文を見せない", () => {
  it.each([
    ["表示の反映を保留する", true],
    ["表示の反映を保留しない", false],
  ])(
    "#151 AC-13 R2: POST の応答の後に（%s）、覆いを外した瞬間に件名・案件番号・本文が無く、下書きは残る",
    async (_label, holdDisplay) => {
      const response = gate();
      world(response.promise);
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
          body: "[UNIT_TEST]151の下書き",
          updatedAt: Date.now(),
        }),
      );
      const { user } = renderScreen();
      await screen.findByText(SECRET);
      const sidebar = screen.getByRole("navigation", { name: "サイドバー" });
      await within(sidebar).findByText(TITLE);
      const wrapper = wrapperOf(sidebar);
      // 本人の POST を送る（サーバーでは確定するが、応答は止める）
      await chooseCaseMenuItem(user, "アーカイブ");
      const dialog = await screen.findByRole("dialog", { name: DIALOG });
      await user.click(
        within(dialog).getByRole("button", { name: "アーカイブ" }),
      );
      await waitFor(() => expect(server151.archived).toBe(true));
      // 「戻る」：離れて戻る。確かめの概要は 404 になり、守りは本人の結果を待つ
      const readsBefore = server151.summaryReads;
      firePageHide();
      firePageShow();
      await waitFor(() =>
        expect(server151.summaryReads).toBeGreaterThan(readsBefore),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(wrapper.hasAttribute("hidden")).toBe(true);
      const first = recordFirstUncover(wrapper);
      // 表示の反映を保留したまま、POST の成功を返す
      const notifications = holdDisplay ? holdQueryNotifications() : null;
      response.release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      // 表示の反映を流す
      notifications?.flush();
      await waitFor(() => expect(wrapper.hasAttribute("hidden")).toBe(false));
      expect(first.text).not.toBeNull();
      expect(first.text).not.toContain(TITLE);
      expect(first.text).not.toContain(CASE_NUMBER);
      expect(first.text).not.toContain(SECRET);
      expect(localStorage.getItem(DRAFT_KEY)).toContain("151の下書き");
      expect(requestAccessLossReload).not.toHaveBeenCalled();
    },
  );
});
