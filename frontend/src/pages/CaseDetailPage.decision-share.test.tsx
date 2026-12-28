// #561 AC-1（5-2 AC-10）、画面 S-17・S-07：案件の画面で開いたスレッドの返信に「案件全体に共有」が出る（配線の確認）。
// 共有の中身（確認画面・送信・失敗）は features/cases/case-decision-share.test.tsx で確かめ、ここでは重ねない。
// API は MSW。データは架空（[UNIT_TEST]）。
import { act, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
import { respondThreadReadOnly } from "../test/thread-handlers";
import { caseKeys } from "../features/cases";
import { CaseDetailPage } from "./CaseDetailPage";

const N = 5611;
const PARENT = message(1, {
  roomId: caseRoomId(N),
  body: "[UNIT_TEST]561案件の親",
  replyCount: 1,
});
const ANSWER = reply(PARENT, 2, {
  body: "[UNIT_TEST]561案件の返信",
  author: OTHER_AUTHOR,
});

function respondRoom() {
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
  );
}

beforeEach(() => {
  respondThreadReadOnly();
  respondRoom();
});

describe("#561 AC-1 S-17 のスレッド", () => {
  it.each([
    ["進行中", "active", 1],
    ["終了", "closed", 0],
  ] as const)(
    "#561 AC-1: %sの案件の画面で開いたスレッドの返信に、出す数は %s → %i",
    async (_label, status, count) => {
      respondCases({
        summaries: [caseSummary(N, { status })],
        details: [caseDetail(N, { status })],
      });
      respondReplies({
        parent: PARENT,
        replies: [ANSWER],
        caseRoom: true,
        caseId: caseId(N),
        replyBlockedReason: status === "closed" ? "case_closed" : null,
        roomWritable: status === "active",
      });
      renderCaseRequestScreen(<CaseDetailPage />, {
        at: `/cases/${caseId(N)}?thread=${PARENT.id}`,
        path: "/cases/:caseId",
      });
      const pane = await screen.findByRole("region", { name: "スレッド" });
      await within(pane).findByText("[UNIT_TEST]561案件の返信");
      expect(
        within(pane).queryAllByRole("button", { name: /案件全体に共有/ }),
      ).toHaveLength(count);
    },
  );
});

describe("#561 AC-6 S-17 の確認画面の確かめ", () => {
  it("#561 AC-6: 確認のための概要の取得が一時的に失敗しても、案件の画面（やり取りと書きかけ）は残り、確認画面で確かめ直せる", async () => {
    respondCases({
      summaries: [caseSummary(N)],
      details: [caseDetail(N)],
    });
    respondReplies({
      parent: PARENT,
      replies: [ANSWER],
      caseRoom: true,
      caseId: caseId(N),
    });
    const { user } = renderCaseRequestScreen(<CaseDetailPage />, {
      at: `/cases/${caseId(N)}?thread=${PARENT.id}`,
      path: "/cases/:caseId",
    });
    const pane = await screen.findByRole("region", { name: "スレッド" });
    await within(pane).findByText("[UNIT_TEST]561案件の返信");
    const draft = "[UNIT_TEST]561書きかけ";
    // userEvent は「[」を特殊なキーの始まりとして読むため、2つ重ねて文字として入れる
    await user.type(
      screen.getByRole("textbox", { name: "メッセージ" }),
      "[[UNIT_TEST]561書きかけ",
    );
    server.use(
      http.get(`/api/cases/${caseId(N)}`, () =>
        HttpResponse.json(
          { code: "INTERNAL", message: "[UNIT_TEST]一時的な失敗" },
          { status: 500 },
        ),
      ),
    );
    await user.click(
      within(pane).getByRole("button", { name: /案件全体に共有/ }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "決定事項を案件全体に共有",
    });
    expect(
      await within(dialog).findByRole("button", { name: "確かめ直す" }),
    ).toBeDefined();
    expect(
      within(dialog).getByRole("button", { name: "共有する" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("heading", { level: 2, name: "やり取り" }),
    ).toBeDefined();
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "メッセージ" })
        .value,
    ).toBe(draft);
  });
});

describe("#561 AC-1・AC-6 S-17 の概要で先に終了と分かったとき", () => {
  function respondWritableThread() {
    // 返信の取得の応答は、まだ書き込める（古い）まま
    respondReplies({
      parent: PARENT,
      replies: [ANSWER],
      caseRoom: true,
      caseId: caseId(N),
      roomWritable: true,
      replyBlockedReason: null,
    });
  }

  it("#561 AC-1: 案件の画面の概要が終了なら、返信の取得がまだ書き込めると答えていても入口を出さない", async () => {
    respondCases({
      summaries: [caseSummary(N, { status: "closed" })],
      details: [caseDetail(N, { status: "closed" })],
    });
    respondWritableThread();
    renderCaseRequestScreen(<CaseDetailPage />, {
      at: `/cases/${caseId(N)}?thread=${PARENT.id}`,
      path: "/cases/:caseId",
    });
    const pane = await screen.findByRole("region", { name: "スレッド" });
    await within(pane).findByText("[UNIT_TEST]561案件の返信");
    expect(
      within(pane).queryAllByRole("button", { name: /案件全体に共有/ }),
    ).toHaveLength(0);
  });

  it("#561 AC-6: 確認中に案件の画面の概要で終了と分かったら、返信の取得を待たずに送れなくする", async () => {
    respondCases({
      summaries: [caseSummary(N)],
      details: [caseDetail(N)],
    });
    respondWritableThread();
    const { user, client } = renderCaseRequestScreen(<CaseDetailPage />, {
      at: `/cases/${caseId(N)}?thread=${PARENT.id}`,
      path: "/cases/:caseId",
    });
    const pane = await screen.findByRole("region", { name: "スレッド" });
    await within(pane).findByText("[UNIT_TEST]561案件の返信");
    await user.click(
      within(pane).getByRole("button", { name: /案件全体に共有/ }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "決定事項を案件全体に共有",
    });
    const submit = () =>
      within(dialog).getByRole("button", { name: "共有する" });
    // 共有先は「{案件番号}　{件名}」。Testing Library は空白を半角1つにそろえて比べる
    await within(dialog).findByText(`${caseNumberOf(N)} ${caseTitle(N)}`);
    await vi.waitFor(() => expect(submit()).toHaveProperty("disabled", false));
    // 別の社員が終了した。案件の画面の概要・詳細だけが先に取り直される
    respondCases({
      summaries: [caseSummary(N, { status: "closed" })],
      details: [caseDetail(N, { status: "closed" })],
    });
    await act(async () => {
      await client.refetchQueries({ queryKey: caseKeys.all });
    });
    expect(submit()).toHaveProperty("disabled", true);
    expect(
      await within(dialog).findByText("終了した案件のため、共有できません"),
    ).toBeDefined();
    expect(
      within(pane).queryAllByRole("button", { name: /案件全体に共有/ }),
    ).toHaveLength(0);
  });
});
