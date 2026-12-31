// #551（151-b の仕上げ。計画 第3版 第4節・第5節 N8・N9）：決定事項の共有の確認画面（#561）と、本人の案件のアーカイブ（#151）が重なったとき。
// N9：本人のアーカイブの結果を待つ間に、確認画面の確かめが 404 になった。確定（settleVerifiedCaseAccess）は結果を待つ Promise を返し、
//   画面はその結果を使わない（失敗だけを標準の報告へ渡す。コミット 961762aa）。結果ごとに、戻せない処理（読み込み直し・下書きの消去）を確かめる：
//   成功 → 行わない／失敗・時間切れ → 1回だけ行う／破棄（参加し直した）→ 行わない。どの場合も、標準の報告（reportError）に何も渡らない。
//   結果は、404 が確定の入口に届き、確定が結果を待つ Promise を返したのを確かめてから出す（入口に届く前に試験が終わらない）。今の本体で通る対照。
//   確定の Promise が拒否されたら、その例外を標準の報告へ1回だけ渡す（レビュー1回目 軽微4）。
// N8：確認画面を開いている間に案件の片付けが走ったら、共有先の件名・番号を画面に出し続けず、「共有を中止しました」と閉じるボタンに切り替える。
//   決定文の入力欄・「共有先を確かめています」は残さない。確かめを取り直さず、新しい喪失の確定も起こさない（レビュー1回目 軽微1）。
// 確定の入口（settleVerifiedCaseAccess）は、本物のまま呼び出しを数える（1件だけ拒否に差し替える）。
// ThreadPane（S-07）に renderCaseDecisionShare を差し込んで描く（case-decision-share.test.tsx と同じ形）。API は MSW。データは架空（testuser_・[UNIT_TEST]）。
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caseId,
  caseNumberOf,
  caseRoomId,
  caseSummary,
  caseTitle,
  respondCases,
} from "../../test/case-handlers";
import {
  apiErrorResponse,
  message,
  OTHER_AUTHOR,
  reply,
  respondReplies,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp, respondSelf, SELF } from "../../test/thread-harness";
import { requestAccessLossReload } from "../access-loss";
import { authKeys } from "../auth";
import { ThreadPane } from "../threads";
import {
  settleVerifiedCaseAccess,
  startCaseParticipationPeriod,
} from "./case-access-loss-monitor";
import {
  beginOwnArchive,
  OWN_ARCHIVE_VERDICT_TIMEOUT_MS,
} from "./case-own-archive";
import { forgetCaseContent } from "./hooks/useCaseWrites";
import { renderCaseDecisionShare } from "./index";

vi.mock("./case-access-loss-monitor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./case-access-loss-monitor")>();
  return {
    ...actual,
    settleVerifiedCaseAccess: vi.fn(actual.settleVerifiedCaseAccess),
  };
});

const N = 5519;
const CASE_ID = caseId(N);
const ROOM = caseRoomId(N);
const SHARE = /案件全体に共有/;
const DESTINATION = `${caseNumberOf(N)} ${caseTitle(N)}`;
const LOST = "この案件に投稿できなくなったため、共有を中止しました";
/** 持ち主の端末の、この案件の部屋の下書き（キーは独立に書く。draft-policy.ts の形） */
const ROOM_DRAFT = `internal-system:draft:v1:${SELF.id}:room:${ROOM}`;

const PARENT = message(1, {
  roomId: ROOM,
  body: "[UNIT_TEST]5519見積書の初版",
  author: { id: SELF.id, displayName: SELF.displayName },
});
const THEIRS = reply(PARENT, 2, {
  body: "[UNIT_TEST]5519取り外しと搬出を含みます",
  author: OTHER_AUTHOR,
});

function build(fakeTimers = false) {
  respondCases({ summaries: [caseSummary(N)] });
  respondReplies({
    parent: PARENT,
    replies: [THEIRS],
    caseRoom: true,
    caseId: CASE_ID,
    replyBlockedReason: null,
    joined: true,
    roomWritable: true,
  });
  return renderInApp(
    <ThreadPane
      parentMessageId={PARENT.id}
      renderReplyAction={renderCaseDecisionShare}
    />,
    { path: `/threads?thread=${PARENT.id}`, fakeTimers },
  );
}

/** 確認画面の確かめ（概要の取得）の回数を数える。respond で答えを決める */
function countSummaryGets(respond: () => Response) {
  const gets = { count: 0 };
  server.use(
    http.get(`/api/cases/${CASE_ID}`, () => {
      gets.count += 1;
      return respond();
    }),
  );
  return gets;
}

/** 部屋への投稿（共有）の回数 */
function countRoomPosts() {
  const posts = { count: 0 };
  server.use(
    http.post("/api/rooms/:roomId/messages", () => {
      posts.count += 1;
      return HttpResponse.json(
        {
          id: "01JTESTMSG55190000000000N9",
          roomId: ROOM,
          createdAt: "2026-12-28T00:00:00.000Z",
        },
        { status: 201 },
      );
    }),
  );
  return posts;
}

const dialog = () =>
  screen.getByRole("dialog", { name: "決定事項を案件全体に共有" });

async function openShare(user: ReturnType<typeof renderInApp>["user"]) {
  await screen.findByText(/取り外しと搬出/);
  const row = within(screen.getByRole("log", { name: "返信一覧" }))
    .getAllByRole("listitem")
    .find((li) => (li.textContent ?? "").includes("取り外しと搬出"));
  if (row === undefined) throw new Error("返信の行がありません");
  await user.click(within(row).getByRole("button", { name: SHARE }));
}

/** 通知の配布と Promise の後続を流す（偽の時計のときも進める） */
async function flush(fakeTimers: boolean) {
  await act(async () => {
    if (fakeTimers) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

let reported: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  respondSelf();
  respondThreadReadOnly();
  vi.mocked(requestAccessLossReload).mockClear();
  vi.mocked(settleVerifiedCaseAccess).mockClear();
  reported = vi.spyOn(globalThis, "reportError");
});

afterEach(() => {
  reported.mockRestore();
  vi.useRealTimers();
});

/**
 * 本人のアーカイブの結果を待つ間に、確認画面の確かめが 404 になるまで進める。
 * 待っている間は、読み込み直しも下書きの消去も行っていないことを確かめてから返す
 */
async function shareNotFoundWhileOwnArchivePending(fakeTimers = false) {
  if (fakeTimers) vi.useFakeTimers({ shouldAdvanceTime: true });
  const posts = countRoomPosts();
  const { user, client } = build(fakeTimers);
  await screen.findByText(/取り外しと搬出/);
  await waitFor(() =>
    expect(client.getQueryData(authKeys.session)).toBeDefined(),
  );
  // 確かめを始める前に書いた、この案件の部屋の下書き
  window.localStorage.setItem(
    ROOM_DRAFT,
    JSON.stringify({
      body: "[UNIT_TEST]5519部屋の書きかけ",
      updatedAt: Date.now() - 1000,
    }),
  );
  const operation = beginOwnArchive(client, SELF.id, CASE_ID);
  const gets = countSummaryGets(() =>
    apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]見つかりません"),
  );
  await openShare(user);
  await waitFor(() => expect(gets.count).toBe(1));
  // 404 が確定の入口に届き、確定が本人の結果を待つ Promise を返した
  await waitFor(() =>
    expect(settleVerifiedCaseAccess).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ userId: SELF.id, caseId: CASE_ID }),
      "notFound",
    ),
  );
  expect(settleVerifiedCaseAccess).toHaveBeenCalledTimes(1);
  expect(
    vi.mocked(settleVerifiedCaseAccess).mock.results[0]?.value,
  ).toBeInstanceOf(Promise);
  await flush(fakeTimers);
  await flush(fakeTimers);
  expect(requestAccessLossReload).not.toHaveBeenCalled();
  expect(window.localStorage.getItem(ROOM_DRAFT)).not.toBeNull();
  return { client, operation, posts, gets };
}

const lostReload = () => ({
  ownerId: SELF.id,
  reason: "lost",
  caseId: CASE_ID,
});

describe("#551 N9 本人のアーカイブの結果待ちの間に、共有の確認画面で 404（対照）", () => {
  it("#551 N9 成功: 本人のアーカイブが成功したら、読み込み直しも下書きの消去も行わず、標準の報告に何も渡さない", async () => {
    const { operation, posts } = await shareNotFoundWhileOwnArchivePending();

    act(() => operation.succeeded());
    await flush(false);
    await flush(false);

    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(ROOM_DRAFT)).not.toBeNull();
    expect(reported).not.toHaveBeenCalled();
    expect(posts.count).toBe(0);
  });

  it("#551 N9 失敗: 本人のアーカイブが失敗したら、待っていた読み込み直しを1回だけ求め、確かめより前の下書きを消す。標準の報告に何も渡さない", async () => {
    const { client, operation, posts } =
      await shareNotFoundWhileOwnArchivePending();

    act(() => operation.failed());

    await waitFor(() =>
      expect(requestAccessLossReload).toHaveBeenCalledWith(
        client,
        lostReload(),
      ),
    );
    await flush(false);
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(ROOM_DRAFT)).toBeNull();
    expect(reported).not.toHaveBeenCalled();
    expect(posts.count).toBe(0);
  });

  it("#551 N9 時間切れ: 結果が分からないまま30秒が過ぎたら、失敗と同じに1回だけ行い、後から届いた成功では取り消さない。標準の報告に何も渡さない", async () => {
    const { client, operation, posts } =
      await shareNotFoundWhileOwnArchivePending(true);

    // 時計は実時間でも少し進む（shouldAdvanceTime）ので、境界の手前は余裕を持って見る
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OWN_ARCHIVE_VERDICT_TIMEOUT_MS - 5000);
    });
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    await waitFor(() =>
      expect(requestAccessLossReload).toHaveBeenCalledWith(
        client,
        lostReload(),
      ),
    );
    act(() => operation.succeeded());
    await flush(true);
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(ROOM_DRAFT)).toBeNull();
    expect(reported).not.toHaveBeenCalled();
    expect(posts.count).toBe(0);
  });

  it("#551 N9 破棄: 結果を待つ間に参加し直したら、待っていた処理を行わず、後から失敗が届いても行わない。標準の報告に何も渡さない", async () => {
    const { client, operation, posts } =
      await shareNotFoundWhileOwnArchivePending();

    act(() => startCaseParticipationPeriod(client, SELF.id, CASE_ID));
    await flush(false);
    act(() => operation.failed());
    await flush(false);
    await flush(false);

    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(ROOM_DRAFT)).not.toBeNull();
    expect(reported).not.toHaveBeenCalled();
    expect(posts.count).toBe(0);
  });

  it("#551 N9 軽微4: 確定の Promise が拒否されたら、その例外を標準の報告へ1回だけ渡す", async () => {
    const failure = new Error("[UNIT_TEST]5519確定の失敗");
    // 報告は受け止めるだけにする（本物は window の error にするため、試験の外の例外として数えられる）
    reported.mockImplementation(() => undefined);
    vi.mocked(settleVerifiedCaseAccess).mockImplementationOnce(() =>
      Promise.reject(failure),
    );
    const { user, client } = build();
    await screen.findByText(/取り外しと搬出/);
    countSummaryGets(() =>
      apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]見つかりません"),
    );
    await openShare(user);
    await waitFor(() =>
      expect(settleVerifiedCaseAccess).toHaveBeenCalledWith(
        client,
        expect.objectContaining({ caseId: CASE_ID }),
        "notFound",
      ),
    );
    await waitFor(() => expect(reported).toHaveBeenCalledWith(failure));
    await flush(false);
    await flush(false);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(settleVerifiedCaseAccess).toHaveBeenCalledTimes(1);
  });
});

describe("#551 N8 確認画面を開いている間の、案件の片付け", () => {
  it("#551 N8 軽微1: 片付けが走ったら、開いている確認画面を「共有を中止しました」と閉じるボタンに切り替え、件名・番号・決定文・確かめ中の表示を残さない。確かめの取り直しも新しい確定もしない", async () => {
    const posts = countRoomPosts();
    const { user, client } = build();
    const gets = countSummaryGets(() => HttpResponse.json(caseSummary(N)));
    await openShare(user);
    expect(await within(dialog()).findByText(DESTINATION)).toBeDefined();
    expect(gets.count).toBe(1);

    // 部屋が分からない資格の喪失の片付け（スレッドには触れないので、確認画面は開いたまま）
    await act(async () => {
      await forgetCaseContent(client, SELF.id, CASE_ID);
    });

    expect(await within(dialog()).findByText(LOST)).toBeDefined();
    expect(within(dialog()).queryByText(DESTINATION)).toBeNull();
    expect(
      within(dialog()).queryByRole("textbox", { name: "決定文" }),
    ).toBeNull();
    expect(within(dialog()).queryByText("共有先を確かめています")).toBeNull();
    expect(
      within(dialog()).queryByRole("button", { name: "共有する" }),
    ).toBeNull();
    expect(
      within(dialog()).queryByRole("button", { name: "確かめ直す" }),
    ).toBeNull();
    await flush(false);
    expect(gets.count).toBe(1);
    expect(settleVerifiedCaseAccess).not.toHaveBeenCalled();
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    await user.click(within(dialog()).getByRole("button", { name: "閉じる" }));
    expect(
      screen.queryByRole("dialog", { name: "決定事項を案件全体に共有" }),
    ).toBeNull();
    expect(posts.count).toBe(0);
  });
});
