// #391 AC-1〜AC-5（計画 plan391b の 8-4 節・8-5 節）：画面の結合の確かめ。実際の認証の枠（RequireAuth）と案件の画面（S-17）、
// 復元の守り（main.tsx と同じ組み立て）、読み取りの失敗の方針（main.tsx と同じく、守りの後・描画の前に、auth の判定の関数を渡して登録）をつなぐ。
//   - セッション・概要・詳細・TODO・添付を一度正常に取得し、未保存の TODO の題名（下書きを持たない入力）を入れる
//   - 覆いの間（合成した pagehide の後）に、通常の取り直しの GET を、5種類それぞれ・すべて通信の失敗にする
//   - 覆いの間、同じ子と入力要素がつながったままで、対象の Query に失敗が書かれない。再試行の成功と、通常の GET の送り直しの後も、同じ要素と値が残る
//   - #355 の対照：復元でないとき・方針を登録しない文書では、セッションの一時的な失敗が Query に届いても、同じ子と入力を保つ
//   - 409 の接続：守りの概要の確かめが 409 で、その後のセッションの GET が通信の失敗でも、待たされず、守りは failed まで進み、再試行を出す。
//     そのとき、セッションの Query は失敗になり、認証の枠の表示が入れ替わる（C-209 (5) の既知の動き。方式 B でも残る限界）
// 判定と分岐の網羅は、単体（services/api-client.restore.test.ts・features/access-loss/page-restore-read-policy*.test.ts）に任せる。
// 合成した pagehide・pageshow は、実際の bfcache の保存・復元の証拠ではない。jsdom では、隠した要素のフォーカス・スクロールが実際のブラウザと違う
// （隠しても blur されない・スクロールが無い）ので、フォーカス・選択範囲・スクロールの保持は E2E と実際の復元の確かめ（M3）に任せ、ここでは同じ要素と値を見る。
// 読み込み直しの状態は、このファイルで、手で切り替えられる差し替えにする。入口は vi.fn。データはすべて架空（testuser_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：test/read-policy-harness.ts と test/page-restore-harness.tsx の冒頭
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccessLossBoundary } from "../features/access-loss";
import { getPageRestoreState } from "../features/access-loss/page-restore-guard";
import { RequireAuth } from "../features/auth/components/RequireAuth";
import { SessionCheckFailureNotice } from "../features/auth/components/SessionCheckFailureNotice";
import { restoreBeforeUnload } from "../features/leave-guard";
import { TEST_USER } from "../test/auth-handlers";
import {
  caseAttachment,
  caseAttachmentName,
} from "../test/case-attachment-handlers";
import {
  PARTICIPANT_CREATOR,
  caseDetail,
  caseId,
  caseSummary,
} from "../test/case-handlers";
import { todoItem, todoTitle } from "../test/case-todo-handlers";
import { FakeBroadcastChannel } from "../test/fake-broadcast-channel";
import {
  RESTORE_FAILED_TEXT,
  RETRY_BUTTON,
  afterLaterRoundTrip,
  disposePageRestoreGuards,
  firePageHide,
  firePageShow,
  installRestoreGuardLikeMain,
  isCovered,
  isUncovered,
  newRestoreClient,
  sessionOf,
} from "../test/page-restore-harness";
import {
  disposeReadPolicyWorld,
  installReadPolicyLikeMain,
} from "../test/read-policy-harness";
import { server } from "../test/server";
import { CaseDetailPage } from "./CaseDetailPage";

const reloadState = vi.hoisted(() => {
  let value: "idle" | "waiting" | "reloading" = "idle";
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: "idle" | "waiting" | "reloading") {
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});

vi.mock(
  "../features/access-loss/reload-after-access-loss",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    requestAccessLossReload: vi.fn(() => Promise.resolve()),
    requestUserSwitchReload: vi.fn(),
    noteDraftsRemain: vi.fn(),
    getAccessLossReloadState: reloadState.get,
    subscribeAccessLossReloadState: reloadState.subscribe,
    retryReloadNavigationAfterPageRestore: vi.fn(),
  }),
);
vi.mock("../features/access-loss/browser-location", () => ({
  reloadPage: vi.fn(),
  replacePage: vi.fn(),
}));

const USER = TEST_USER.id;
const DESCRIPTION = "[UNIT_TEST]391案件の画面の説明";
const TYPED_TITLE = "391未保存の題名";
const SESSION_CHECK_FAILED = "ログイン状態を確認できませんでした。";

type Kind = "session" | "summary" | "detail" | "todos" | "attachments";
const KINDS: readonly Kind[] = [
  "session",
  "summary",
  "detail",
  "todos",
  "attachments",
];
type Next = "ok" | "network" | { status: number; code: string };

type Net = {
  /** 真の間は、決めた答えの無い要求を、すべて通信の失敗にする（オフライン） */
  offline: boolean;
  /** 種類ごとの、次の要求から順に使う答え（空なら offline に従う） */
  queue: Record<Kind | "messages", Next[]>;
  served: Record<Kind | "messages", number>;
  failed: Record<Kind | "messages", number>;
};

function counts(): Record<Kind | "messages", number> {
  return {
    session: 0,
    summary: 0,
    detail: 0,
    todos: 0,
    attachments: 0,
    messages: 0,
  };
}

/** S-17 の通常の取得と、守りの直接の確かめ（同じ URL）に、種類ごとの答えを返す */
function respondCaseScreen(n: number): Net {
  const net: Net = {
    offline: false,
    queue: {
      session: [],
      summary: [],
      detail: [],
      todos: [],
      attachments: [],
      messages: [],
    },
    served: counts(),
    failed: counts(),
  };
  const respond = (kind: Kind | "messages", ok: () => Response) => () => {
    net.served[kind] += 1;
    const next = net.queue[kind].shift() ?? (net.offline ? "network" : "ok");
    if (next === "ok") return ok();
    net.failed[kind] += 1;
    if (next === "network") return HttpResponse.error();
    return HttpResponse.json(
      { code: next.code, message: "[UNIT_TEST]391失敗" },
      { status: next.status },
    );
  };
  server.use(
    http.get(
      "/api/auth/session",
      respond("session", () => HttpResponse.json(sessionOf(TEST_USER))),
    ),
    http.get(
      "/api/cases/:caseId",
      respond("summary", () => HttpResponse.json(caseSummary(n))),
    ),
    http.get(
      "/api/cases/:caseId/detail",
      respond("detail", () =>
        HttpResponse.json(
          caseDetail(n, {
            description: DESCRIPTION,
            participants: [PARTICIPANT_CREATOR],
          }),
        ),
      ),
    ),
    http.get(
      "/api/cases/:caseId/todos",
      respond("todos", () =>
        HttpResponse.json({
          items: [todoItem(1)],
          nextCursor: null,
          progress: { done: 0, total: 1 },
        }),
      ),
    ),
    http.get(
      "/api/cases/:caseId/attachments",
      respond("attachments", () =>
        HttpResponse.json({ items: [caseAttachment(1)], nextCursor: null }),
      ),
    ),
    http.get(
      "/api/rooms/:roomId/messages",
      respond("messages", () =>
        HttpResponse.json({ items: [], nextCursor: null, hasMore: false }),
      ),
    ),
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  return net;
}

function keyOf(kind: Kind, n: number): readonly unknown[] {
  if (kind === "session") return ["auth", "session"];
  return ["cases", kind, USER, caseId(n)];
}

type Screen = {
  n: number;
  net: Net;
  client: QueryClient;
  wrapper: HTMLElement;
  title: HTMLInputElement;
};

/** 境界の包み：描画の入れ物の直下の要素のうち、画面の中身（text）を含むもの */
function wrapperContaining(container: HTMLElement, text: string): HTMLElement {
  const node = screen.getByText(text);
  const wrapper = [...container.children].find((child) => child.contains(node));
  if (!(wrapper instanceof HTMLElement))
    throw new Error("境界の包みがありません");
  return wrapper;
}

/**
 * main.tsx と同じ組み立て（守り → 方針 → 描画）で、認証の枠と S-17 を描き、5種類の取得が成功して落ち着くまで待ってから、
 * 未保存の TODO の題名を入れる
 */
async function renderCaseScreen(
  n: number,
  options: { policy: boolean } = { policy: true },
): Promise<Screen> {
  const net = respondCaseScreen(n);
  const client = newRestoreClient();
  installRestoreGuardLikeMain(client);
  if (options.policy) installReadPolicyLikeMain();
  const { container } = render(
    <QueryClientProvider client={client}>
      <AccessLossBoundary>
        <MemoryRouter initialEntries={[`/cases/${caseId(n)}`]}>
          <Routes>
            <Route
              path="/cases/:caseId"
              element={
                <RequireAuth>
                  <SessionCheckFailureNotice />
                  <CaseDetailPage />
                </RequireAuth>
              }
            />
          </Routes>
        </MemoryRouter>
      </AccessLossBoundary>
    </QueryClientProvider>,
  );
  await screen.findByText(DESCRIPTION);
  await screen.findByText(todoTitle(1));
  await screen.findByText(caseAttachmentName(1));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  for (const kind of KINDS)
    expect(client.getQueryState(keyOf(kind, n))?.status).toBe("success");
  const title = screen.getByLabelText("題名");
  if (!(title instanceof HTMLInputElement))
    throw new Error(
      "[UNIT_TEST]391 準備の誤り：TODO の題名の入力欄がありません",
    );
  await userEvent.setup().type(title, TYPED_TITLE);
  return {
    n,
    net,
    client,
    wrapper: wrapperContaining(container, DESCRIPTION),
    title,
  };
}

/** 覆いの間に、通常の取り直し（表示中の Query すべて）を始める。始めた取り直しの約束を返す（最後に必ず待って、決着させる） */
function refetchVisibleQueries(page: Screen): Promise<void> {
  let refetching: Promise<void> = Promise.resolve();
  act(() => {
    refetching = page.client.refetchQueries({ type: "active" });
  });
  return refetching;
}

/** 同じ入力要素がつながったまま、値も残っている */
function expectSameInput(page: Screen) {
  expect(page.title.isConnected).toBe(true);
  expect(screen.getByLabelText("題名")).toBe(page.title);
  expect(page.title.value).toBe(TYPED_TITLE);
}

/** 対象の Query に、失敗が書かれていない（取得済みの成功のまま） */
function expectNoQueryFailure(page: Screen, kinds: readonly Kind[]) {
  for (const kind of kinds) {
    const state = page.client.getQueryState(keyOf(kind, page.n));
    expect(state?.status).toBe("success");
    expect(state?.error).toBeNull();
  }
}

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  vi.stubGlobal("reportError", vi.fn());
  FakeBroadcastChannel.clearSent();
  reloadState.set("idle");
});
afterEach(() => {
  // 方針を先に、守りを後に解除する（計画 8-5。守りの解除の idle で、後始末の間の要求を送り直させない）
  disposeReadPolicyWorld();
  disposePageRestoreGuards();
  restoreBeforeUnload();
  vi.unstubAllGlobals();
});

describe("#391 AC-1・AC-2・AC-3 計画 8-4 5種類の通常の取得を、それぞれ覆いの間に失敗させる", () => {
  it.each([
    ["session", "network"],
    ["session", { status: 503, code: "SERVICE_UNAVAILABLE" }],
    ["summary", "network"],
    ["detail", "network"],
    ["todos", "network"],
    ["attachments", { status: 500, code: "INTERNAL_ERROR" }],
  ] as [Kind, Next][])(
    "#391 AC-1・AC-2・AC-3: 覆いの間に、%s の通常の取り直しだけが失敗（%j）しても、同じ子と入力が残り、Query に失敗が書かれない。確かめの成功の後、送り直しの成功で、同じ要素と値のまま外れる",
    async (kind, failure) => {
      const page = await renderCaseScreen(3911);
      firePageHide(true);
      expect(isCovered(page.wrapper)).toBe(true);
      page.net.queue[kind].push(failure);
      const refetching = refetchVisibleQueries(page);
      await waitFor(() => expect(page.net.failed[kind]).toBe(1));
      await afterLaterRoundTrip();
      expectSameInput(page);
      expectNoQueryFailure(page, [kind]);
      expect(screen.queryByText(SESSION_CHECK_FAILED)).toBeNull();
      const servedBeforeShow = page.net.served[kind];
      firePageShow(true);
      await waitFor(() => expect(isUncovered(page.wrapper)).toBe(true));
      await act(async () => {
        await refetching;
      });
      // 待たせた GET は、守りが外れた後に、新しく1回だけ送り直された（セッション・概要は、守りの直接の確かめの1回も含む）
      const direct = kind === "session" || kind === "summary" ? 1 : 0;
      expect(page.net.served[kind]).toBe(servedBeforeShow + direct + 1);
      expect(page.net.failed[kind]).toBe(1);
      expectSameInput(page);
      expectNoQueryFailure(page, KINDS);
      expect(page.client.getQueryState(keyOf(kind, page.n))?.fetchStatus).toBe(
        "idle",
      );
    },
  );
});

describe("#391 AC-1・AC-2・AC-3 計画 8-4 すべての通信が失敗する（オフライン）", () => {
  it("#391 AC-1・AC-2・AC-3: 覆いの間に5種類の通常の取り直しがすべて通信の失敗になり、守りの直接の確かめも失敗して再試行が出ても、同じ子と入力が残る。オンラインに戻して再試行すると、外れて、送り直しの結果で、同じ要素と値のまま表示が続く", async () => {
    const page = await renderCaseScreen(3912);
    firePageHide(true);
    page.net.offline = true;
    const refetching = refetchVisibleQueries(page);
    await waitFor(() => {
      for (const kind of KINDS) expect(page.net.failed[kind]).toBe(1);
    });
    await afterLaterRoundTrip();
    expectSameInput(page);
    expectNoQueryFailure(page, KINDS);
    firePageShow(true);
    const retry = await screen.findByRole("button", { name: RETRY_BUTTON });
    expect(screen.getByText(RESTORE_FAILED_TEXT)).toBeTruthy();
    expect(getPageRestoreState()).toBe("failed");
    expect(isCovered(page.wrapper)).toBe(true);
    expectSameInput(page);
    expectNoQueryFailure(page, KINDS);
    expect(screen.queryByText(SESSION_CHECK_FAILED)).toBeNull();
    // オンラインに戻しただけでは、外れない（再試行で確かめる）
    page.net.offline = false;
    await afterLaterRoundTrip();
    expect(isCovered(page.wrapper)).toBe(true);
    await userEvent.setup().click(retry);
    await waitFor(() => expect(isUncovered(page.wrapper)).toBe(true));
    await act(async () => {
      await refetching;
    });
    expectSameInput(page);
    expectNoQueryFailure(page, KINDS);
    for (const kind of KINDS)
      expect(page.client.getQueryState(keyOf(kind, page.n))?.fetchStatus).toBe(
        "idle",
      );
    expect(screen.queryByText(SESSION_CHECK_FAILED)).toBeNull();
  });
});

describe("#391 AC-4 計画 8-4 対照", () => {
  function expectSessionFailureNotice() {
    expect(
      screen.getByText(
        "ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。",
      ),
    ).toBeTruthy();
    // 覆われている場合も、同じ知らせが文書の中に残っていることを確かめる。
    expect(screen.getByText("確認し直す", { selector: "button" })).toBeTruthy();
  }
  it("#355 AC-2・AC-6（#391 AC-4 の対照を置き換え）: 方針を登録していても、復元でない（覆っていない）ときのセッションの取得の通信の失敗は、待たされずに Query に届く。認証の枠は子を外さず、同じ入力要素と値が残る", async () => {
    const page = await renderCaseScreen(3913);
    const sessionBefore = page.client.getQueryData(["auth", "session"]);
    page.net.queue.session.push("network");
    await act(async () => {
      await page.client.refetchQueries({ queryKey: ["auth", "session"] });
    });
    await afterLaterRoundTrip();
    const session = page.client.getQueryState(["auth", "session"]);
    expect(session?.status).toBe("error");
    expect(session?.data).toBe(sessionBefore);
    expectSameInput(page);
    expectSessionFailureNotice();
    expect(screen.queryByText(SESSION_CHECK_FAILED)).toBeNull();
  });

  it("#355 AC-6（#391 の再現の対照を置き換え）: 方針を登録しない文書では、覆いの間のセッションの通常の取り直しの通信の失敗が、待たされずに Query に届く（方針が無ければ、失敗は届く）。認証の枠は子を外さない", async () => {
    const page = await renderCaseScreen(3914, { policy: false });
    const sessionBefore = page.client.getQueryData(["auth", "session"]);
    firePageHide(true);
    page.net.queue.session.push("network");
    await act(async () => {
      await page.client.refetchQueries({ queryKey: ["auth", "session"] });
    });
    await afterLaterRoundTrip();
    const session = page.client.getQueryState(["auth", "session"]);
    expect(session?.status).toBe("error");
    expect(session?.data).toBe(sessionBefore);
    expectSameInput(page);
    expectSessionFailureNotice();
    expect(screen.queryByText(SESSION_CHECK_FAILED)).toBeNull();
    expect(isCovered(page.wrapper)).toBe(true);
  });

  it("#355 AC-1・AC-2: 取得済みのセッションの通常の取り直しが HTTP 500 で終わっても、認証の枠は子を外さず、同じ入力要素と値が残り、「ログイン状態を確認できませんでした。」に入れ替わらない", async () => {
    const page = await renderCaseScreen(3551);
    const sessionBefore = page.client.getQueryData(["auth", "session"]);
    page.net.queue.session.push({ status: 500, code: "INTERNAL_ERROR" });
    await act(async () => {
      await page.client.refetchQueries({ queryKey: ["auth", "session"] });
    });
    await afterLaterRoundTrip();
    const session = page.client.getQueryState(["auth", "session"]);
    expect(session?.status).toBe("error");
    expect(session?.data).toBe(sessionBefore);
    expectSameInput(page);
    expectSessionFailureNotice();
    expect(screen.queryByText(SESSION_CHECK_FAILED)).toBeNull();
  });
});

describe("#391 AC-5 計画 8-4 409 の接続（main.tsx と同じ組み立て）", () => {
  it("#391 AC-5: 守りのセッションの直接の確かめは成功し、概要の確かめが 409 SESSION_USER_MISMATCH、その後のセッションの GET が通信の失敗でも、その GET は待たされず、守りは failed まで進んで再試行を出す。セッションの Query は失敗になり、認証の枠の表示は入れ替わる（C-209 (5) の既知の動き）", async () => {
    const page = await renderCaseScreen(3915);
    const sessionServed = page.net.served.session;
    // 守りの直接の確かめ（成功）→ 409 の後の確かめ（通信の失敗）
    page.net.queue.session.push("ok", "network");
    page.net.queue.summary.push({ status: 409, code: "SESSION_USER_MISMATCH" });
    firePageHide(true);
    firePageShow(true);
    expect(
      await screen.findByRole("button", { name: RETRY_BUTTON }),
    ).toBeTruthy();
    expect(getPageRestoreState()).toBe("failed");
    expect(isCovered(page.wrapper)).toBe(true);
    // 409 の後のセッションの GET は、待たされずに失敗として届いた（送り直しも無い）
    await afterLaterRoundTrip();
    expect(page.net.served.session).toBe(sessionServed + 2);
    expect(page.net.failed.session).toBe(1);
    expect(page.client.getQueryState(["auth", "session"])?.status).toBe(
      "error",
    );
    expect(screen.getByText(SESSION_CHECK_FAILED)).toBeTruthy();
  });
});
