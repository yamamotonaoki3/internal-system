// #151（151-b）PR レビュー 1 回目の直し（R4・R5・M1・M6・M7）：S-17 のアーカイブの成功・資格の変化・結果の残り方。API は MSW。データはすべて架空（[UNIT_TEST]）。
//   R4：アーカイブの成功で、案件の行を「参加中」「すべての案件」の両方のキャッシュ（全ページ）から外す（件名・番号を残さない）。取り直しが止まっても・失敗しても同じ
//   R5：管理の資格を失ったら、確認・再認証・入力を捨てる。遅れて届いた成功は、別の画面を奪わない（片付けはする）。本人のアーカイブの成功は、資格の喪失として扱わない
//   M1：理由を MutationCache の変数に残さない
//   M6：理由が空・空白だけなら、理由を送らない（送ると 422 になる）
//   M7：残りの文字数は、上限の判定と同じく前後の空白を除いて数える
import {
  QueryClient,
  QueryClientProvider,
  type InfiniteData,
} from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse, delay } from "msw";
import { Link, MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getAccessLossReloadState } from "../features/access-loss";
import { authKeys } from "../features/auth";
import { ReauthProvider } from "../features/auth/ReauthProvider";
import type { CasePage, CaseSummary } from "../features/cases/api/case-api";
import { caseKeys } from "../features/cases";
import { TEST_USER } from "../test/auth-handlers";
import {
  caseDetail,
  caseId,
  caseRoomId,
  caseSummary,
  outsiderSummary,
} from "../test/case-handlers";
import { chooseCaseMenuItem } from "../test/case-manage-menu";
import { apiErrorResponse } from "../test/message-handlers";
import { server } from "../test/server";
import { CaseDetailPage } from "./CaseDetailPage";

const N = 181;
const OTHER = 182;
const DIALOG = /をアーカイブしますか/;
const USER = TEST_USER.id;
const DRAFT_KEY = `internal-system:draft:v1:${USER}:room:${caseRoomId(N)}`;
const REASON = "[UNIT_TEST]151統合のため";

type Posted = { body: unknown };
type World = {
  /** 管理の資格（概要の canManage）。偽にすると、参加者のまま管理の資格を失った状態になる */
  canManage: boolean;
  /** アーカイブが済んだ（概要・詳細は 404 になる） */
  archived: boolean;
  /** アーカイブの応答を止める関門（開けるまで返さない） */
  gate: Promise<void> | null;
  posts: Posted[];
  /** 案件の一覧の取り直しの応答 */
  list: "hang" | "fail";
};

const state: World = {
  canManage: true,
  archived: false,
  gate: null,
  posts: [],
  list: "hang",
};

function world(view: "participant" | "manager", opened: Partial<World> = {}) {
  Object.assign(state, {
    canManage: true,
    archived: false,
    gate: null,
    posts: [],
    list: "hang",
    ...opened,
  });
  server.use(
    http.get("/api/cases/:caseId/detail", () =>
      state.archived
        ? apiErrorResponse(404, "NOT_FOUND", "案件が見つかりません")
        : view === "participant"
          ? HttpResponse.json(caseDetail(N, caseSummary(N)))
          : apiErrorResponse(403, "FORBIDDEN", "参加者だけが見られます"),
    ),
    http.get("/api/cases/:caseId", () =>
      state.archived
        ? apiErrorResponse(404, "NOT_FOUND", "案件が見つかりません")
        : HttpResponse.json(
            view === "participant"
              ? caseSummary(N, { canManage: state.canManage })
              : outsiderSummary(N, {
                  canManage: state.canManage,
                  participantCount: 3,
                }),
          ),
    ),
    http.get("/api/cases", async () => {
      if (state.list === "fail")
        return apiErrorResponse(500, "INTERNAL_ERROR", "エラー");
      await delay("infinite");
      return HttpResponse.json({ items: [], nextCursor: null });
    }),
    http.post("/api/cases/:caseId/delete", async ({ request }) => {
      state.posts.push({ body: await request.json() });
      await state.gate;
      state.archived = true;
      return HttpResponse.json({
        id: caseId(N),
        archivedAt: "2026-11-18T00:00:00.000Z",
      });
    }),
  );
}

function Layout() {
  return (
    <>
      <Link to="/elsewhere">ほかの画面へ</Link>
      <Outlet />
    </>
  );
}

function renderScreen(options: { reauthenticated?: boolean } = {}) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  const session = {
    user: TEST_USER,
    mustChangePassword: false,
    reauthenticatedAt:
      options.reauthenticated === false ? null : new Date().toISOString(),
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

type Rendered = ReturnType<typeof renderScreen>;

function seedLists(client: QueryClient) {
  const page = (
    items: CaseSummary[],
  ): InfiniteData<CasePage, string | null> => ({
    pages: [{ items, nextCursor: null }],
    pageParams: [null],
  });
  client.setQueryData(
    caseKeys.list(USER, "joined", "active"),
    page([caseSummary(N), caseSummary(OTHER)]),
  );
  client.setQueryData(
    caseKeys.list(USER, "all", "active"),
    page([outsiderSummary(OTHER), caseSummary(N)]),
  );
}

function listedIds(client: QueryClient): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const scope of ["joined", "all"] as const) {
    const data = client.getQueryData<InfiniteData<CasePage>>(
      caseKeys.list(USER, scope, "active"),
    );
    result[scope] = (data?.pages ?? []).flatMap((p) =>
      p.items.map((item) => item.id),
    );
  }
  return result;
}

async function openArchive(user: Rendered["user"]) {
  await chooseCaseMenuItem(user, "アーカイブ");
  return screen.findByRole("dialog", { name: DIALOG });
}

async function confirmArchive(dialog: HTMLElement, user: Rendered["user"]) {
  await user.click(within(dialog).getByRole("button", { name: "アーカイブ" }));
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  state.gate = null;
});

describe("#151 AC-3 R4 アーカイブの成功で、案件の行を両方の一覧から外す", () => {
  it.each([["hang" as const], ["fail" as const]])(
    "#151 AC-3 R4: 一覧の取り直しが %s でも、成功の直後に、参加中・すべての案件の両方から行が消え、ほかの案件は残る",
    async (list) => {
      world("participant", { list });
      const { client, user } = renderScreen();
      seedLists(client);
      const dialog = await openArchive(user);
      await confirmArchive(dialog, user);
      await screen.findByText("案件の一覧の画面");
      expect(listedIds(client)).toEqual({
        joined: [caseId(OTHER)],
        all: [caseId(OTHER)],
      });
    },
  );
});

describe("#151 AC-13 R5 管理の資格を失ったら、確認と再認証を捨てる", () => {
  async function loseManagement(client: QueryClient) {
    state.canManage = false;
    await client.invalidateQueries({
      queryKey: caseKeys.summary(USER, caseId(N)),
    });
  }

  it("#151 AC-13 R5: 参加者のまま管理の資格を失うと、確認のダイアログが消え、資格が戻っても出てこない", async () => {
    world("participant");
    const { client, user } = renderScreen();
    await openArchive(user);
    await loseManagement(client);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull(),
    );
    state.canManage = true;
    await client.invalidateQueries({
      queryKey: caseKeys.summary(USER, caseId(N)),
    });
    await screen.findByRole("button", { name: "案件の操作" });
    expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull();
  });

  it("#151 AC-13 R5: 再認証を待っているあいだに管理の資格を失うと、再認証の入力も消え、アーカイブは送られない", async () => {
    world("participant");
    const { client, user } = renderScreen({ reauthenticated: false });
    const dialog = await openArchive(user);
    await confirmArchive(dialog, user);
    await screen.findByRole("dialog", { name: "再認証" });
    await loseManagement(client);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
    );
    expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull();
    expect(state.posts).toEqual([]);
  });
});

describe("#151 AC-13 R5 アーカイブの成功の後の画面と資格の扱い", () => {
  it("#151 AC-13 R5: 本人のアーカイブの成功は、一覧へ移り、資格の喪失として扱わない（読み込み直しなし・下書きを残す）", async () => {
    world("participant");
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: "[UNIT_TEST]151の下書き", updatedAt: Date.now() }),
    );
    const { user } = renderScreen();
    const dialog = await openArchive(user);
    await confirmArchive(dialog, user);
    await screen.findByText("案件の一覧の画面");
    // 取り直しの 404 が届く時間を待つ
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getAccessLossReloadState()).toBe("idle");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("151の下書き");
    expect(screen.queryByText(/アクセスできなくなりました/)).toBeNull();
  });

  it("#151 AC-13 R5: 応答が遅れて届いても、別の画面を開いていれば奪わない（片付けはする）", async () => {
    let release: () => void = () => undefined;
    world("participant", {
      gate: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    const { client, user } = renderScreen();
    seedLists(client);
    const dialog = await openArchive(user);
    await confirmArchive(dialog, user);
    await waitFor(() => expect(state.posts).toHaveLength(1));
    await user.click(screen.getByRole("link", { name: "ほかの画面へ" }));
    await screen.findByText("ほかの画面");
    release();
    await waitFor(() =>
      expect(listedIds(client)).toEqual({
        joined: [caseId(OTHER)],
        all: [caseId(OTHER)],
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByText("ほかの画面")).toBeTruthy();
    expect(screen.queryByText("案件の一覧の画面")).toBeNull();
  });
});

describe("#151 M1・M6・M7 理由の扱い", () => {
  it("#151 AC-13 M1: 422（理由）でも成功でも、理由は MutationCache の変数に残らない。失敗のあと、入力と欄のエラーは残る", async () => {
    world("manager");
    server.use(
      http.post("/api/cases/:caseId/delete", async ({ request }) => {
        state.posts.push({ body: await request.json() });
        return HttpResponse.json(
          {
            code: "VALIDATION_ERROR",
            message: "入力内容を確認してください",
            fields: ["reason"],
          },
          { status: 422 },
        );
      }),
    );
    const { client, user } = renderScreen();
    const dialog = await openArchive(user);
    const box = within(dialog).getByRole("textbox", { name: /理由/ });
    await user.click(box);
    await user.paste(REASON);
    await confirmArchive(dialog, user);
    expect(await within(dialog).findByText(/理由は500文字以内/)).toBeTruthy();
    expect((box as HTMLTextAreaElement).value).toBe(REASON);
    const kept = client
      .getMutationCache()
      .getAll()
      .map((mutation) => JSON.stringify(mutation.state.variables ?? null));
    expect(kept.some((variables) => variables.includes(REASON))).toBe(false);
    expect(state.posts[0]?.body).toEqual({ reason: REASON });
  });

  it("#151 AC-2 M6: 理由が空白だけなら、理由を送らない（送ると 422 になるため）", async () => {
    world("manager");
    const { user } = renderScreen();
    const dialog = await openArchive(user);
    await user.type(
      within(dialog).getByRole("textbox", { name: /理由/ }),
      "   ",
    );
    await confirmArchive(dialog, user);
    await waitFor(() => expect(state.posts).toHaveLength(1));
    expect(state.posts[0]?.body).toEqual({});
  });

  it("#151 AC-2 M7: 残りの文字数は、前後の空白を除いて数える（上限の判定と同じ）", async () => {
    world("manager");
    const { user } = renderScreen();
    const dialog = await openArchive(user);
    await user.click(within(dialog).getByRole("textbox", { name: /理由/ }));
    await user.paste(`  ${"あ".repeat(10)}  `);
    expect(within(dialog).getByText(/残り490文字/)).toBeTruthy();
  });
});
