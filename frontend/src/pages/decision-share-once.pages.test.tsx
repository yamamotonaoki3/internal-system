// #564 AC-1・AC-3：案件の画面（S-17）とスレッド一覧（S-35）の、どちらから開いた決定共有でも、共通の経路で操作の番号
// （decisionShareKey、UUID の形）を付けて案件の部屋へ1件送る（実装より先に書く試験。修正前は番号を送らないため失敗する）。
// 案件の画面のやり取りの入力欄からの通常の投稿には、番号を付けない（正常対照）。
// 共有の分岐（二度押し・応答なし・409 など）は features/cases/case-decision-share.once.test.tsx で確かめ、ここでは重ねない。
// 入力の項目名 decisionShareKey は設計の案に合わせた仮の名前（公開 API の確定ではない）。API は MSW。データは架空（[UNIT_TEST]）。
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import {
  caseDetail,
  caseId,
  caseNumberOf,
  caseRoomId,
  caseSummary,
  caseTitle,
  respondCases,
} from "../test/case-handlers";
import { renderCaseRequestScreen } from "../test/case-request-handlers";
import {
  message,
  OTHER_AUTHOR,
  reply,
  respondReplies,
} from "../test/message-handlers";
import { server } from "../test/server";
import {
  respondMyThreads,
  respondThreadReadOnly,
} from "../test/thread-handlers";
import { renderInApp, respondSelf } from "../test/thread-harness";
import { CaseDetailPage } from "./CaseDetailPage";
import { ThreadsPage } from "./ThreadsPage";

const N = 5641;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PARENT = message(1, {
  roomId: caseRoomId(N),
  body: "[UNIT_TEST]564案件の親",
  replyCount: 1,
});
const ANSWER = reply(PARENT, 2, {
  body: "[UNIT_TEST]564案件の返信",
  author: OTHER_AUTHOR,
});

type Sent = Record<string, unknown> & { roomId: string };

/** 部屋の一覧・既読と、部屋への投稿の記録 */
function respondRoom() {
  const posts: Sent[] = [];
  server.use(
    http.get("/api/rooms/:roomId/messages", ({ request }) => {
      const after = new URL(request.url).searchParams.get("after");
      return HttpResponse.json({
        items: after === null ? [PARENT] : [],
        nextCursor: null,
        hasMore: false,
      });
    }),
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
    http.post("/api/rooms/:roomId/messages", async ({ params, request }) => {
      posts.push({
        roomId: String(params.roomId),
        ...((await request.json()) as Record<string, unknown>),
      });
      return HttpResponse.json(
        {
          id: "01JTESTMSG5640000000000002",
          roomId: caseRoomId(N),
          createdAt: "2026-12-23T00:00:00.000Z",
        },
        { status: 201 },
      );
    }),
  );
  return posts;
}

function respondCaseThread() {
  respondCases({ summaries: [caseSummary(N)], details: [caseDetail(N)] });
  respondReplies({
    parent: PARENT,
    replies: [ANSWER],
    caseRoom: true,
    caseId: caseId(N),
  });
}

async function shareFrom(user: { click: (e: Element) => Promise<void> }) {
  const pane = await screen.findByRole("region", { name: "スレッド" });
  await within(pane).findByText("[UNIT_TEST]564案件の返信");
  await user.click(
    within(pane).getByRole("button", { name: /案件全体に共有/ }),
  );
  const dialog = screen.getByRole("dialog", {
    name: "決定事項を案件全体に共有",
  });
  await within(dialog).findByText(`${caseNumberOf(N)} ${caseTitle(N)}`);
  const submit = within(dialog).getByRole("button", { name: "共有する" });
  await waitFor(() => expect(submit).toHaveProperty("disabled", false));
  await user.click(submit);
  expect(await screen.findByText("案件全体に共有しました")).toBeDefined();
}

beforeEach(() => {
  respondThreadReadOnly();
});

describe("#564 AC-1 S-17・S-35 の共通の経路で番号を付ける", () => {
  it("#564 AC-1: S-17（案件の画面）で開いたスレッドから共有すると、案件の部屋へ番号付きの投稿を1件送る", async () => {
    const posts = respondRoom();
    respondCaseThread();
    const { user } = renderCaseRequestScreen(<CaseDetailPage />, {
      at: `/cases/${caseId(N)}?thread=${PARENT.id}`,
      path: "/cases/:caseId",
    });
    await shareFrom(user);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.roomId).toBe(caseRoomId(N));
    expect(posts[0]?.decisionShareKey).toEqual(expect.stringMatching(UUID));
  });

  it("#564 AC-1: S-35（スレッド一覧）で開いたスレッドから共有すると、案件の部屋へ番号付きの投稿を1件送る", async () => {
    const posts = respondRoom();
    respondSelf();
    respondMyThreads([]);
    respondCaseThread();
    const { user } = renderInApp(<ThreadsPage />, {
      path: `/threads?thread=${PARENT.id}`,
    });
    await shareFrom(user);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.roomId).toBe(caseRoomId(N));
    expect(posts[0]?.decisionShareKey).toEqual(expect.stringMatching(UUID));
  });
});

describe("#564 AC-3 通常の投稿には番号を付けない（正常対照。修正前から通る）", () => {
  it("#564 AC-3: S-17 のやり取りの入力欄から送る通常の投稿には、decisionShareKey を付けない", async () => {
    const posts = respondRoom();
    respondCaseThread();
    const { user } = renderCaseRequestScreen(<CaseDetailPage />, {
      at: `/cases/${caseId(N)}`,
      path: "/cases/:caseId",
    });
    const box = await screen.findByRole("textbox", { name: "メッセージ" });
    await user.type(box, "[[UNIT_TEST]564通常の投稿");
    await user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty("decisionShareKey");
  });
});
