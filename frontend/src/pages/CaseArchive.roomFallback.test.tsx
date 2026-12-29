// #151：S-17 で、詳細の取得が失敗している（部屋の ID が詳細から分からない）うちにアーカイブしても、
// 概要が示す参加者の部屋で後片付けをする。整理スペースに、その部屋のメッセージ・ファイルの内容を残さない。
// API は MSW。データはすべて架空（[UNIT_TEST]）。項目は対象ごとに別の ID にし（同じ対象は1件まで。C-72）、
// 期待は、操作の前に、投入するものとは別のオブジェクトとして作る。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import type { PersonalItem } from "../../../shared/personal-space-rules";
import { authKeys } from "../features/auth";
import { ReauthProvider } from "../features/auth/ReauthProvider";
import { TEST_USER } from "../test/auth-handlers";
import { caseId, caseRoomId, caseSummary } from "../test/case-handlers";
import { chooseCaseMenuItem } from "../test/case-manage-menu";
import { apiErrorResponse } from "../test/message-handlers";
import { server } from "../test/server";
import { CaseDetailPage } from "./CaseDetailPage";

const N = 553;
const USER = { ...TEST_USER, id: "01JTESTMEMBER5510000000A01" };
const OTHER_ROOM = "01JTESTRM55100000000000002";
const MESSAGE = "01JTESTMSG5510000000000001";
const OTHER_ROOM_MESSAGE = "01JTESTMSG5510000000000002";
const DIALOG = /をアーカイブしますか/;
// キーは本番の関数を使わず、リテラルで独立に書く（["personal-space", "items", 利用者, フォルダ, ページ数]）
const ITEMS_KEY = ["personal-space", "items", USER.id, "none", 1];

type Page = { items: PersonalItem[]; hasMore: boolean };

const messageItem = (
  n: number,
  roomId: string,
  messageId: string,
): PersonalItem => ({
  itemId: `01JTESTPERS55100000000000${n}`,
  targetId: messageId,
  folderId: null,
  registeredAt: "2026-12-29T00:00:00.000Z",
  targetType: "message",
  sourceStatus: "available",
  display: {
    roomName: "[UNIT_TEST]553案件の部屋",
    roomKind: "case",
    authorDisplayName: "testuser_553",
    createdAt: "2026-12-29T00:00:00.000Z",
    isReply: false,
    excerpt: `[UNIT_TEST]553の本文${n}`,
    hasBody: true,
    hasAttachments: false,
  },
  destination: {
    roomId,
    roomKind: "case",
    messageId,
    parentMessageId: null,
  },
});

function world() {
  const posts: unknown[] = [];
  server.use(
    http.get("/api/cases/:caseId/detail", () =>
      apiErrorResponse(500, "INTERNAL_ERROR", "[UNIT_TEST]詳細の取得の失敗"),
    ),
    http.get("/api/cases/:caseId", () =>
      HttpResponse.json(caseSummary(N, { canManage: true })),
    ),
    http.get("/api/cases", () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
    http.post("/api/cases/:caseId/delete", async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json({
        id: caseId(N),
        archivedAt: "2026-12-29T00:00:00.000Z",
      });
    }),
  );
  return { posts };
}

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  // 直近に再認証した状態（再認証のダイアログを挟まない）
  const session = {
    user: USER,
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
            <Route path="/cases/:caseId" element={<CaseDetailPage />} />
            <Route path="/cases" element={<p>案件の一覧の画面</p>} />
          </Routes>
        </ReauthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, user };
}

describe("#151 詳細が取れていないうちのアーカイブの後片付け", () => {
  it("#151: 詳細の取得が失敗していても、概要の部屋のメッセージを整理スペースから隠し、ほかの部屋のものは残す", async () => {
    const { posts } = world();
    const { client, user } = renderScreen();
    const items = [
      messageItem(1, caseRoomId(N), MESSAGE),
      messageItem(2, OTHER_ROOM, OTHER_ROOM_MESSAGE),
    ];
    client.setQueryData<Page>(ITEMS_KEY, { items, hasMore: false });
    const expected = [
      {
        itemId: "01JTESTPERS551000000000001",
        targetId: MESSAGE,
        folderId: null,
        registeredAt: "2026-12-29T00:00:00.000Z",
        targetType: "message",
        sourceStatus: "archived",
        display: null,
        destination: null,
      },
      messageItem(2, OTHER_ROOM, OTHER_ROOM_MESSAGE),
    ];
    await screen.findByText("[UNIT_TEST]詳細の取得の失敗");

    await chooseCaseMenuItem(user, "アーカイブ");
    const dialog = await screen.findByRole("dialog", { name: DIALOG });
    await user.click(
      within(dialog).getByRole("button", { name: "アーカイブ" }),
    );
    await screen.findByText("案件の一覧の画面");

    expect(posts).toHaveLength(1);
    await waitFor(() =>
      expect(client.getQueryData<Page>(ITEMS_KEY)?.items).toEqual(expected),
    );
  });
});
