// #561 AC-1（5-2 AC-10）、画面 S-35・S-07：スレッド一覧から開いた案件のスレッドの返信に「案件全体に共有」が出る（配線の確認）。
// 通常のチャンネル・DM のスレッドには出ない。共有の中身は features/cases/case-decision-share.test.tsx で確かめる。
// API は MSW。データは架空（[UNIT_TEST]）。
import { screen, waitFor, within } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import {
  caseId,
  caseNumberOf,
  caseRoomId,
  caseSummary,
  caseTitle,
  outsiderSummary,
  respondCases,
} from "../test/case-handlers";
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
  threadItem,
} from "../test/thread-handlers";
import { requestAccessLossReload } from "../features/access-loss";
import { renderInApp, respondSelf } from "../test/thread-harness";
import { ThreadsPage } from "./ThreadsPage";

const N = 5612;

describe("#561 AC-1 S-35 から開いたスレッド", () => {
  it.each([
    ["案件のスレッド", caseId(N), 1],
    ["通常のチャンネル・DM のスレッド", null, 0],
  ] as const)("#561 AC-1: %sの返信に出す数 → %i", async (_label, id, count) => {
    // 案件のスレッドの親は、概要の部屋（channelId）と同じ部屋にする
    const parent = message(1, {
      body: "[UNIT_TEST]561一覧の親",
      ...(id !== null && { roomId: caseRoomId(N) }),
    });
    respondSelf();
    respondThreadReadOnly();
    respondMyThreads([]);
    respondCases({ summaries: [caseSummary(N)] });
    respondReplies({
      parent,
      replies: [
        reply(parent, 2, {
          body: "[UNIT_TEST]561一覧の返信",
          author: OTHER_AUTHOR,
        }),
      ],
      caseRoom: id !== null,
      caseId: id,
    });
    renderInApp(<ThreadsPage />, { path: `/threads?thread=${parent.id}` });
    const pane = await screen.findByRole("region", { name: "スレッド" });
    await within(pane).findByText("[UNIT_TEST]561一覧の返信");
    expect(
      within(pane).queryAllByRole("button", { name: /案件全体に共有/ }),
    ).toHaveLength(count);
  });
});

describe("#561 AC-3 S-35 から共有する", () => {
  it("#561 AC-3: S-35 で開いた案件のスレッドの返信から、確認画面を経て、案件の部屋へ1件だけ投稿する", async () => {
    const parent = message(1, {
      roomId: caseRoomId(N),
      body: "[UNIT_TEST]561一覧の親",
    });
    const posts: { roomId: string; body: string }[] = [];
    respondSelf();
    respondThreadReadOnly();
    respondMyThreads([]);
    respondCases({ summaries: [caseSummary(N)] });
    respondReplies({
      parent,
      replies: [
        reply(parent, 2, {
          body: "[UNIT_TEST]561一覧の返信",
          author: OTHER_AUTHOR,
        }),
      ],
      caseRoom: true,
      caseId: caseId(N),
    });
    server.use(
      http.post("/api/rooms/:roomId/messages", async ({ params, request }) => {
        const json = (await request.json()) as { body: string };
        posts.push({ roomId: String(params.roomId), body: json.body });
        return HttpResponse.json(
          {
            id: "01JTESTMSG9999999999999998",
            roomId: caseRoomId(N),
            createdAt: "2026-12-22T00:00:00.000Z",
          },
          { status: 201 },
        );
      }),
    );
    const { user } = renderInApp(<ThreadsPage />, {
      path: `/threads?thread=${parent.id}`,
    });
    const pane = await screen.findByRole("region", { name: "スレッド" });
    await within(pane).findByText("[UNIT_TEST]561一覧の返信");
    await user.click(
      within(pane).getByRole("button", { name: /案件全体に共有/ }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "決定事項を案件全体に共有",
    });
    // 共有先は「{案件番号}　{件名}」。Testing Library は空白を半角1つにそろえて比べる
    expect(
      await within(dialog).findByText(`${caseNumberOf(N)} ${caseTitle(N)}`),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "共有する" }));
    expect(await screen.findByText("案件全体に共有しました")).toBeDefined();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.roomId).toBe(caseRoomId(N));
    expect(posts[0]?.body).toContain("[UNIT_TEST]561一覧の返信");
    expect(posts[0]?.body).toContain(
      `/cases/${caseId(N)}?thread=${parent.id}&reply=`,
    );
  });
});

describe("#561 AC-6 S-35 の確認中に資格の喪失が確定したとき", () => {
  it("#561 AC-6: 確認の概要で参加者でないと分かったら、次の取得を待たずに、一覧のこの案件の行を消し、読み込み直し（画面を隠す）に進む", async () => {
    vi.mocked(requestAccessLossReload).mockClear();
    const parentBody = "[UNIT_TEST]561喪失の親";
    const item = threadItem(1, {
      room: { kind: "channel", id: caseRoomId(N), name: "[UNIT_TEST]561部屋" },
      caseId: caseId(N),
      parent: { body: parentBody },
    });
    respondSelf();
    respondThreadReadOnly();
    respondMyThreads([item]);
    respondCases({ summaries: [caseSummary(N)] });
    respondReplies({
      parent: item.parent,
      replies: [
        reply(item.parent, 2, {
          body: "[UNIT_TEST]561喪失の返信",
          author: OTHER_AUTHOR,
        }),
      ],
      caseRoom: true,
      caseId: caseId(N),
    });
    const { user } = renderInApp(<ThreadsPage />, {
      path: `/threads?thread=${item.parent.id}`,
    });
    const pane = await screen.findByRole("region", { name: "スレッド" });
    await within(pane).findByText("[UNIT_TEST]561喪失の返信");
    expect(
      within(
        await screen.findByRole("list", { name: "スレッド一覧" }),
      ).getAllByText(parentBody).length,
    ).toBeGreaterThan(0);
    // 別の社員が参加者から外した。返信・一覧の取り直しは答えない（次の取得を待たずに隠すことを確かめる）
    server.use(
      http.get(`/api/cases/${caseId(N)}`, () =>
        HttpResponse.json(outsiderSummary(N)),
      ),
      http.get(`/api/messages/${item.parent.id}/replies`, async () => {
        await delay("infinite");
      }),
      http.get("/api/me/threads", async () => {
        await delay("infinite");
      }),
    );
    await user.click(
      within(pane).getByRole("button", { name: /案件全体に共有/ }),
    );
    // 一覧のこの部屋の行は、片付けで消える（一覧の取り直しは答えないので、取り直しの結果ではない）
    const rowsInList = () => {
      const list = screen.queryByRole("list", { name: "スレッド一覧" });
      return list === null ? [] : within(list).queryAllByText(parentBody);
    };
    await waitFor(() => expect(rowsInList()).toEqual([]));
    // 開いているスレッドの中身は、片付けに続く読み込み直しの間、境界（AccessLossBoundary）が画面全体を隠す（入口は test/setup.ts で差し替え済み）
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
  });
});

describe("#561 AC-6 S-35 で確認中にスレッドを移る", () => {
  it("#561 AC-6: 確認中に別の案件のスレッドへ移ったら、前の確認画面は閉じ、移った先から共有すると移った先の案件にだけ投稿する", async () => {
    const M = N + 1;
    const first = threadItem(1, {
      room: { kind: "channel", id: caseRoomId(N), name: "[UNIT_TEST]561部屋1" },
      caseId: caseId(N),
      parent: { body: "[UNIT_TEST]561移る前の親" },
    });
    const second = threadItem(2, {
      room: { kind: "channel", id: caseRoomId(M), name: "[UNIT_TEST]561部屋2" },
      caseId: caseId(M),
      parent: { body: "[UNIT_TEST]561移った先の親" },
    });
    const posts: { roomId: string; body: string }[] = [];
    respondSelf();
    respondThreadReadOnly();
    respondMyThreads([first, second]);
    respondCases({ summaries: [caseSummary(N), caseSummary(M)] });
    respondReplies({
      parent: first.parent,
      replies: [
        reply(first.parent, 3, {
          body: "[UNIT_TEST]561移る前の返信",
          author: OTHER_AUTHOR,
        }),
      ],
      caseRoom: true,
      caseId: caseId(N),
    });
    respondReplies({
      parent: second.parent,
      replies: [
        reply(second.parent, 4, {
          body: "[UNIT_TEST]561移った先の返信",
          author: OTHER_AUTHOR,
        }),
      ],
      caseRoom: true,
      caseId: caseId(M),
    });
    server.use(
      http.post("/api/rooms/:roomId/messages", async ({ params, request }) => {
        const json = (await request.json()) as { body: string };
        posts.push({ roomId: String(params.roomId), body: json.body });
        return HttpResponse.json(
          {
            id: "01JTESTMSG9999999999999997",
            roomId: String(params.roomId),
            createdAt: "2026-12-22T00:00:00.000Z",
          },
          { status: 201 },
        );
      }),
    );
    const { user } = renderInApp(<ThreadsPage />, {
      path: `/threads?thread=${first.parent.id}`,
    });
    const pane = await screen.findByRole("region", { name: "スレッド" });
    await within(pane).findByText("[UNIT_TEST]561移る前の返信");
    await user.click(
      within(pane).getByRole("button", { name: /案件全体に共有/ }),
    );
    expect(
      screen.getByRole("dialog", { name: "決定事項を案件全体に共有" }),
    ).toBeDefined();
    // 一覧から別のスレッドを開く（jsdom の dialog は背後の操作を止めないので、画面の移動として押す）
    const list = screen.getByRole("list", { name: "スレッド一覧" });
    await user.click(within(list).getByText("[UNIT_TEST]561移った先の親"));
    const moved = await screen.findByRole("region", { name: "スレッド" });
    await within(moved).findByText("[UNIT_TEST]561移った先の返信");
    expect(
      screen.queryByRole("dialog", { name: "決定事項を案件全体に共有" }),
    ).toBeNull();
    await user.click(
      within(moved).getByRole("button", { name: /案件全体に共有/ }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "決定事項を案件全体に共有",
    });
    expect(
      await within(dialog).findByText(`${caseNumberOf(M)} ${caseTitle(M)}`),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "共有する" }));
    expect(await screen.findByText("案件全体に共有しました")).toBeDefined();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.roomId).toBe(caseRoomId(M));
    expect(posts[0]?.body).toContain("[UNIT_TEST]561移った先の返信");
    expect(posts[0]?.body).not.toContain("移る前");
  });
});
