// #151（レビュー3回目 T3・U2）：本人のアーカイブの結果待ちと、復元の守り（「戻る」）・ほかのタブからの合図。
// T3：確かめが 404 でも、本人の成功待ちなら覆いを持ったまま結果を待ち、成功なら外し（中身は捨ててある・下書きは残る）、失敗・時間切れなら読み込み直しに渡す。
// U2：合図による読み込み直しも、本人の結果を待つ。データは架空。
// R1（レビュー4回目）：結果待ちが、参加し直し（画面の外の確かめが参加者を返した）で破棄されたら、読み込み直しは始まっていないので、引き渡しにせず再試行を出す。
// R3（レビュー4回目）：別のタブで同じ利用者がログインし直した後に、前の操作の失敗が届いても、新しいセッションの下書きを消さない。
import { QueryClient, notifyManager } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPageRestoreGuard } from "../access-loss";
import { requestAccessLossReload } from "../access-loss/reload-after-access-loss";
import {
  attachPageRestoreSurface,
  getPageRestoreState,
  retryPageRestoreVerification,
} from "../access-loss/page-restore-guard";
import {
  authKeys,
  captureLoginGeneration,
  renewLoginGeneration,
} from "../auth";
import { fetchLatestMessages } from "../messages/api/message-api";
import { apiErrorResponse, message } from "../../test/message-handlers";
import { TEST_USER } from "../../test/auth-handlers";
import {
  caseDetail,
  caseId as caseIdOf,
  caseRoomId,
  caseSummary,
} from "../../test/case-handlers";
import { FakeBroadcastChannel } from "../../test/fake-broadcast-channel";
import { server } from "../../test/server";
import { caseKeys } from "./api/query-keys";
import {
  OWN_ARCHIVE_VERDICT_TIMEOUT_MS,
  beginOwnArchive,
} from "./case-own-archive";
import {
  currentLossPeriod,
  currentUserGeneration,
  installCaseAccessLossMonitor,
  settleVerifiedCaseAccess,
  startCaseParticipationPeriod,
} from "./case-access-loss-monitor";
import { installCaseAccessLossRelay } from "./case-access-loss-relay";

const hints = vi.hoisted(() => ({
  listener: null as null | ((hint: unknown) => void),
}));
vi.mock("../access-loss/reload-after-access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestAccessLossReload: vi.fn(() => Promise.resolve()),
}));
vi.mock("../access-loss/access-loss-broadcast", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  subscribeCaseAccessLoss: vi.fn((listener: (hint: unknown) => void) => {
    hints.listener = listener;
    return () => {};
  }),
}));

const N = 3511;
const USER = TEST_USER.id;
const CASE = caseIdOf(N);
const ROOM = caseRoomId(N);
const DRAFT = `internal-system:draft:v1:${USER}:room:${ROOM}`;

let client: QueryClient;
let cleanups: (() => void)[] = [];
const release = vi.fn();

beforeEach(() => {
  localStorage.clear();
  vi.mocked(requestAccessLossReload).mockClear();
  release.mockClear();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(authKeys.session, {
    user: TEST_USER,
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: null,
  });
  client.setQueryData(caseKeys.summary(USER, CASE), caseSummary(N));
  client.setQueryData(caseKeys.detail(USER, CASE), caseDetail(N));
  localStorage.setItem(
    DRAFT,
    JSON.stringify({ body: "[UNIT_TEST]151下書き", updatedAt: Date.now() }),
  );
  cleanups = [installCaseAccessLossMonitor(client)];
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  client.clear();
  vi.useRealTimers();
});

function guard() {
  cleanups.push(
    attachPageRestoreSurface({
      captureView: () => {},
      cover: () => {},
      release,
    }),
    installPageRestoreGuard({
      queryClient: client,
      verifySession: async () => "same",
      onOtherUser: () => {},
      listTargets: () => [{ caseId: CASE, roomId: ROOM }],
      contextOf: (userId, target) => ({
        userId,
        caseId: target.caseId,
        roomId: target.roomId,
        generation: currentUserGeneration(client),
        period: currentLossPeriod(client, userId, target.caseId),
        since: Date.now(),
        login: captureLoginGeneration(),
      }),
      verifyCase: async () => ({ verdict: "notFound", failureStatus: 404 }),
      settleCase: (context, verdict) =>
        settleVerifiedCaseAccess(client, context, verdict),
    }),
  );
}

const restore = () => {
  window.dispatchEvent(
    new PageTransitionEvent("pagehide", { persisted: true }),
  );
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true }),
  );
};
const settleTasks = () => vi.advanceTimersByTimeAsync(0);

describe("#151 AC-13 T3 本人の成功待ちの間の「戻る」", () => {
  it("#151 AC-13 T3: 概要が 404 の後に POST が成功すると、覆いは外れ、中身は戻らず、下書きは残り、読み込み直さない", async () => {
    vi.useFakeTimers();
    const operation = beginOwnArchive(client, USER, CASE);
    guard();
    restore();
    await settleTasks();
    // 結果が出るまでは、覆ったまま
    expect(release).not.toHaveBeenCalled();
    operation.succeeded();
    await settleTasks();
    expect(getPageRestoreState()).toBe("idle");
    expect(release).toHaveBeenCalledWith(true);
    expect(client.getQueryData(caseKeys.detail(USER, CASE))).toBeUndefined();
    expect(localStorage.getItem(DRAFT)).toContain("151下書き");
    expect(requestAccessLossReload).not.toHaveBeenCalled();
  });

  it("#151 AC-13 T3: POST が成功した後の「戻る」でも、覆いは残らない", async () => {
    vi.useFakeTimers();
    beginOwnArchive(client, USER, CASE).succeeded();
    guard();
    restore();
    await settleTasks();
    expect(getPageRestoreState()).toBe("idle");
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT)).toContain("151下書き");
  });

  it.each([["失敗"], ["時間切れ"]])(
    "#151 AC-13 T3: 本人の操作が%sなら、既存の読み込み直しへ渡し、下書きを消す",
    async (how) => {
      vi.useFakeTimers();
      const operation = beginOwnArchive(client, USER, CASE);
      guard();
      restore();
      await settleTasks();
      expect(requestAccessLossReload).not.toHaveBeenCalled();
      if (how === "失敗") operation.failed();
      else await vi.advanceTimersByTimeAsync(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
      await settleTasks();
      expect(requestAccessLossReload).toHaveBeenCalled();
      expect(getPageRestoreState()).toBe("handedOff");
      expect(release).not.toHaveBeenCalled();
      expect(localStorage.getItem(DRAFT)).toBeNull();
    },
  );
});

describe("#151 AC-13 R2 本人の成功で覆いを外す時点に、前の件名・番号を持つキャッシュが残らない", () => {
  const JOINED = caseKeys.list(USER, "joined", "active");

  it.each([["応答の前（結果待ち）"], ["応答の後（成功済み）"]])(
    "#151 AC-13 R2: %sの成功でも、外す時点で概要と一覧の行を捨ててあり、通知の配布より先には外さない",
    async (when) => {
      vi.useFakeTimers();
      client.setQueryData(JOINED, {
        pages: [{ items: [caseSummary(N)], nextCursor: null }],
        pageParams: [undefined],
      });
      const atRelease: { summary: unknown; rows: number }[] = [];
      release.mockImplementationOnce(() => {
        const list = client.getQueryData<{
          pages: { items: { id: string }[] }[];
        }>(JOINED);
        atRelease.push({
          summary: client.getQueryData(caseKeys.summary(USER, CASE)),
          rows:
            list?.pages.flatMap((page) =>
              page.items.filter((item) => item.id === CASE),
            ).length ?? -1,
        });
      });
      const operation = beginOwnArchive(client, USER, CASE);
      if (when === "応答の後（成功済み）") operation.succeeded();
      // 表示の反映（Query の通知の配布）を保留する
      const held: (() => void)[] = [];
      notifyManager.setScheduler((callback) => {
        held.push(callback);
      });
      try {
        guard();
        restore();
        await settleTasks();
        if (when === "応答の前（結果待ち）") operation.succeeded();
        await settleTasks();
        expect(release).not.toHaveBeenCalled();
      } finally {
        notifyManager.setScheduler((callback) => {
          setTimeout(callback, 0);
        });
      }
      for (const callback of held.splice(0)) callback();
      await settleTasks();
      expect(atRelease).toEqual([{ summary: undefined, rows: 0 }]);
      expect(requestAccessLossReload).not.toHaveBeenCalled();
      expect(localStorage.getItem(DRAFT)).toContain("151下書き");
    },
  );
});

describe("#151 AC-13 T3 確かめの後の扱いの順序（復元の守り）", () => {
  type Settle = Parameters<typeof installPageRestoreGuard>[0]["settleCase"];

  function guardWith(settleCase: Settle) {
    cleanups.push(
      attachPageRestoreSurface({
        captureView: () => {},
        cover: () => {},
        release,
      }),
      installPageRestoreGuard({
        queryClient: client,
        verifySession: async () => "same",
        onOtherUser: () => {},
        listTargets: () => [{ caseId: CASE, roomId: ROOM }],
        contextOf: (userId, target) => ({
          userId,
          caseId: target.caseId,
          roomId: target.roomId,
          generation: currentUserGeneration(client),
          period: currentLossPeriod(client, userId, target.caseId),
          since: Date.now(),
          login: captureLoginGeneration(),
        }),
        verifyCase: async () => ({ verdict: "notFound", failureStatus: 404 }),
        settleCase,
      }),
    );
  }

  it("#151 AC-13 T3: 同期で返った扱いは、間を空けずに反映する", async () => {
    vi.useFakeTimers();
    let observed: string | null = null;
    guardWith(() => {
      queueMicrotask(() => {
        observed = getPageRestoreState();
      });
      return "handedOff";
    });
    restore();
    await settleTasks();
    expect(observed).toBe("handedOff");
  });

  it("#151 AC-13 T3: 結果を待つ間にページを離れたら、後から届いた扱いで状態を動かさない", async () => {
    vi.useFakeTimers();
    let answer: (result: "handedOff") => void = () => {};
    guardWith(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    restore();
    await settleTasks();
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
    const left = getPageRestoreState();
    answer("handedOff");
    await settleTasks();
    expect(left).not.toBe("handedOff");
    expect(getPageRestoreState()).toBe(left);
    expect(release).not.toHaveBeenCalled();
  });
});

describe("#151 AC-13 U2 ほかのタブからの合図でも、本人の結果を待つ", () => {
  async function hinted() {
    server.use(
      http.get("/api/cases/:caseId", () =>
        HttpResponse.json(
          { code: "NOT_FOUND", message: "[UNIT_TEST]" },
          { status: 404 },
        ),
      ),
    );
    cleanups.push(installCaseAccessLossRelay(client));
    hints.listener?.({ userId: USER, caseId: CASE });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  it("#151 AC-13 U2: 本人の POST の結果待ちの間は読み込み直さず、成功なら最後まで読み込み直さない", async () => {
    const operation = beginOwnArchive(client, USER, CASE);
    await hinted();
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    operation.succeeded();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requestAccessLossReload).not.toHaveBeenCalled();
  });

  it("#151 AC-13 U2: 本人の操作が失敗したら、合図のとおり読み込み直す", async () => {
    const operation = beginOwnArchive(client, USER, CASE);
    await hinted();
    operation.failed();
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
  });
});

describe("#151 AC-13 R1 本人の結果待ちが、参加し直しで破棄されたときの「戻る」", () => {
  it("#151 AC-13 R1: 画面の外の確かめが参加者を返して待ちが破棄されたら、読み込み直しは始まっていないので、覆いを引き渡しのまま残さず再試行を出す", async () => {
    // 画面の外の確かめ（部屋の 404 → 概要を直接1回取る）の応答を止めておく
    let answerOutside: () => void = () => {};
    const outsideGate = new Promise<void>((resolve) => {
      answerOutside = resolve;
    });
    let outsideReads = 0;
    server.use(
      http.get("/api/cases/:caseId", async () => {
        outsideReads += 1;
        await outsideGate;
        return HttpResponse.json(caseSummary(N));
      }),
    );
    await client.fetchQuery({
      queryKey: ["messages", "room", ROOM],
      queryFn: () =>
        Promise.resolve([
          message(1, { roomId: ROOM, body: "[UNIT_TEST]151本文" }),
        ]),
    });
    server.use(
      http.get("/api/rooms/:roomId/messages", () =>
        apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]151部屋の失敗"),
      ),
    );
    await client
      .fetchQuery({
        queryKey: ["messages", "room", ROOM],
        queryFn: async () => (await fetchLatestMessages(ROOM)).messages,
        staleTime: 0,
      })
      .catch(() => undefined);
    await vi.waitFor(() => expect(outsideReads).toBe(1));
    // その間に本人の POST を送り、「戻る」の確かめが 404 を受けて、本人の結果を待つ
    beginOwnArchive(client, USER, CASE);
    guard();
    restore();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getPageRestoreState()).toBe("verifying");
    // 画面の外の確かめが参加者を返す（参加の期間が進み、本人の結果待ちは破棄される）
    answerOutside();
    await vi.waitFor(() => expect(getPageRestoreState()).not.toBe("verifying"));
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(getPageRestoreState()).toBe("failed");
    expect(release).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT)).toContain("151下書き");
  });

  it("#151 AC-13 R1: 破棄の後の再試行で参加者と分かれば、覆いを外す", async () => {
    const operation = beginOwnArchive(client, USER, CASE);
    let verdict: "notFound" | "participant" = "notFound";
    cleanups.push(
      attachPageRestoreSurface({
        captureView: () => {},
        cover: () => {},
        release,
      }),
      installPageRestoreGuard({
        queryClient: client,
        verifySession: async () => "same",
        onOtherUser: () => {},
        listTargets: () => [{ caseId: CASE, roomId: ROOM }],
        contextOf: (userId, target) => ({
          userId,
          caseId: target.caseId,
          roomId: target.roomId,
          generation: currentUserGeneration(client),
          period: currentLossPeriod(client, userId, target.caseId),
          since: Date.now(),
          login: captureLoginGeneration(),
        }),
        verifyCase: async () =>
          verdict === "notFound"
            ? { verdict: "notFound", failureStatus: 404 }
            : { verdict: "participant", failureStatus: null },
        settleCase: (context, settled) =>
          settleVerifiedCaseAccess(client, context, settled),
      }),
    );
    restore();
    await new Promise((resolve) => setTimeout(resolve, 20));
    startCaseParticipationPeriod(client, USER, CASE);
    await vi.waitFor(() => expect(getPageRestoreState()).toBe("failed"));
    verdict = "participant";
    retryPageRestoreVerification();
    await vi.waitFor(() => expect(getPageRestoreState()).toBe("idle"));
    expect(release).toHaveBeenCalledWith(true);
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    // 破棄の後に届いた本人の結果は、何もしない
    operation.failed();
    expect(requestAccessLossReload).not.toHaveBeenCalled();
  });
});

describe("#151 AC-13 R1 順序の入れ替え：本人の失敗が先、参加者の答えが後", () => {
  it("#151 AC-13 R1: 失敗で読み込み直しへ渡した後に参加し直しが届いても、引き渡しのまま（覆いを外さず、再試行も出さない）", async () => {
    vi.useFakeTimers();
    const operation = beginOwnArchive(client, USER, CASE);
    guard();
    restore();
    await settleTasks();
    operation.failed();
    await settleTasks();
    startCaseParticipationPeriod(client, USER, CASE);
    await settleTasks();
    expect(getPageRestoreState()).toBe("handedOff");
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });
});

describe("#151 AC-13 R3 別のタブで同じ利用者がログインし直した後に、前の操作の失敗が届く", () => {
  const context = () => ({
    userId: USER,
    caseId: CASE,
    roomId: ROOM,
    generation: currentUserGeneration(client),
    period: currentLossPeriod(client, USER, CASE),
    since: Date.now(),
    login: captureLoginGeneration(),
  });
  const NEW_DRAFT = "[UNIT_TEST]151新しいセッションの下書き";

  it("#151 AC-13 R3・静的レビュー 重大3: セッションの Query は同じままでも、前の操作の失敗では新しいセッションの下書きを消さず、いまのログインで確かめ直す（参加者なら残す。読み込み直しは求めて handedOff）", async () => {
    const recheck = { count: 0 };
    server.use(
      http.get("/api/cases/:caseId", () => {
        recheck.count += 1;
        return HttpResponse.json(caseSummary(N));
      }),
    );
    const sessionQuery = client
      .getQueryCache()
      .find({ queryKey: authKeys.session, exact: true });
    const operation = beginOwnArchive(client, USER, CASE);
    const settled = settleVerifiedCaseAccess(client, context(), "notFound");
    // 別のタブ：同じ利用者でログインし直し（同じ端末の保存先を共有する）、同じ部屋に新しい下書きを保存した
    renewLoginGeneration();
    localStorage.setItem(
      DRAFT,
      JSON.stringify({ body: NEW_DRAFT, updatedAt: Date.now() }),
    );
    // 元のタブに 401 が届く前に、前の操作が失敗で返る
    operation.failed();
    expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
    expect(
      client.getQueryCache().find({ queryKey: authKeys.session, exact: true }),
    ).toBe(sessionQuery);
    // 読み込み直しを求めたので、復元の守りには引き渡しを返す（静的レビュー 重大3：入口へ渡せたときだけ handedOff）
    expect(await settled).toBe("handedOff");
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(recheck.count).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
  });

  it("#151 AC-13 R3（対照）: ログインし直していなければ、前の操作の失敗で喪失が確定し、その部屋の下書きを消して読み込み直しを求める", async () => {
    const operation = beginOwnArchive(client, USER, CASE);
    const settled = settleVerifiedCaseAccess(client, context(), "notFound");
    operation.failed();
    expect(await settled).toBe("handedOff");
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
  });

  it("#151 AC-13 R3（順序の入れ替え）: 前の操作の失敗が先、別のタブのログインし直しが後なら、前のセッションの下書きだけを消し、その後に書いた新しい下書きは残す", async () => {
    const operation = beginOwnArchive(client, USER, CASE);
    const settled = settleVerifiedCaseAccess(client, context(), "notFound");
    operation.failed();
    expect(await settled).toBe("handedOff");
    expect(localStorage.getItem(DRAFT)).toBeNull();
    renewLoginGeneration();
    localStorage.setItem(
      DRAFT,
      JSON.stringify({ body: NEW_DRAFT, updatedAt: Date.now() }),
    );
    // 同じ喪失の確定が遅れてもう一度届いても、新しい下書きは消さない
    settleVerifiedCaseAccess(client, context(), "notFound");
    expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
  });

  it("#151 AC-13 R3: 成功の記録も、別のタブでログインし直した後の喪失を止めない", () => {
    beginOwnArchive(client, USER, CASE).succeeded();
    renewLoginGeneration();
    settleVerifiedCaseAccess(client, context(), "notFound");
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
  });
});

// #151（レビュー5回目 重大1）：復元の守りの確定の入口と、本人の結果待ちの時間切れ。別のタブのログインし直しは、保存先の世代の書き換えで表す。
describe("#151 レビュー5回目 重大1 別のタブでのログインし直しと、復元の守り・時間切れ", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";
  const NEW_DRAFT = "[UNIT_TEST]151新しいセッションの下書き";
  const context = () => ({
    userId: USER,
    caseId: CASE,
    roomId: ROOM,
    generation: currentUserGeneration(client),
    period: currentLossPeriod(client, USER, CASE),
    since: Date.now(),
    login: captureLoginGeneration(),
  });
  const saveNewDraft = () =>
    localStorage.setItem(
      DRAFT,
      JSON.stringify({ body: NEW_DRAFT, updatedAt: Date.now() }),
    );

  it("#151 重大1 A: ログインし直しより前に控えた文脈で、後から 404 が届いても、新しいセッションの下書きを消さない", async () => {
    // いまのログインでの確かめ直しは参加者（静的レビュー 重大3。通信を次の試験に持ち越さないよう、終わるまで待つ）
    const recheck = { count: 0 };
    server.use(
      http.get("/api/cases/:caseId", () => {
        recheck.count += 1;
        return HttpResponse.json(caseSummary(N));
      }),
    );
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const old = context();
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveNewDraft();
    await settleVerifiedCaseAccess(client, old, "notFound");
    await vi.waitFor(() => expect(recheck.count).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
  });

  it.each([
    ["世代あり", true],
    ["世代なし（記録なしから始めた）", false],
  ] as const)(
    "#151 重大1 時間切れ（%s）・静的レビュー 重大3: 本人の結果待ちの間に、別のタブでログインし直し（世代の書き込みは失敗）、30秒が過ぎても、新しいセッションの下書きを消さず、いまのログインで確かめ直す（参加者なら残す）",
    async (_name, hasGeneration) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const recheck = { count: 0 };
      server.use(
        http.get("/api/cases/:caseId", () => {
          recheck.count += 1;
          return HttpResponse.json(caseSummary(N));
        }),
      );
      if (hasGeneration)
        localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      beginOwnArchive(client, USER, CASE);
      const settled = settleVerifiedCaseAccess(client, context(), "notFound");
      localStorage.removeItem(GENERATION_KEY);
      saveNewDraft();
      await vi.advanceTimersByTimeAsync(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
      expect(await settled).toBe("handedOff");
      expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(recheck.count).toBe(1));
      await vi.advanceTimersByTimeAsync(0);
      expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
    },
  );

  it("#151 重大1 時間切れ（対照）: ログインし直していなければ、30秒が過ぎたら喪失として下書きを消し、読み込み直しを求める", async () => {
    vi.useFakeTimers();
    beginOwnArchive(client, USER, CASE);
    const settled = settleVerifiedCaseAccess(client, context(), "notFound");
    await vi.advanceTimersByTimeAsync(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
    expect(await settled).toBe("handedOff");
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
  });
});

// #151 静的レビュー（78363700）重大3：本人の POST の結果待ちと、ログインの世代の判定。
// (a) 世代を読む箇所の1つだけで読み出しが一時的に拒まれても、本人の結果待ちの記録を捨てない（捨てると、記録なしとして消去が先に走る）。
// (b) 結果待ちの間に別のタブで同じ利用者がログインし直し、前の POST が失敗・時間切れになったら、何もせずに終わらず、
//     いまのログインで確かめ直す（喪失なら従来どおり消す。参加者なら新しいセッションの下書きを残す）。読み込み直しを求めたときだけ handedOff。
describe("#151 静的レビュー 重大3 本人の結果待ちと、ログインの世代", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";
  const NEW_DRAFT = "[UNIT_TEST]151新しいセッションの下書き";
  const context = () => ({
    userId: USER,
    caseId: CASE,
    roomId: ROOM,
    generation: currentUserGeneration(client),
    period: currentLossPeriod(client, USER, CASE),
    since: Date.now(),
    login: captureLoginGeneration(),
  });
  const saveNewDraft = () =>
    localStorage.setItem(
      DRAFT,
      JSON.stringify({ body: NEW_DRAFT, updatedAt: Date.now() }),
    );
  /** いまのログインでの確かめ直し（概要の直接の取得）の答え */
  function respondRecheck(answer: "participant" | "notFound") {
    const calls = { count: 0 };
    server.use(
      http.get("/api/cases/:caseId", () => {
        calls.count += 1;
        return answer === "participant"
          ? HttpResponse.json(caseSummary(N))
          : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]151概要の404");
      }),
    );
    return calls;
  }
  /** 世代を読む n 回目だけ、保存先の参照を拒む */
  function refuseGenerationReadAt(nth: number) {
    const getItem = Storage.prototype.getItem;
    let reads = 0;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === GENERATION_KEY) {
        reads += 1;
        if (reads === nth)
          throw new DOMException("[UNIT_TEST]151拒否", "SecurityError");
      }
      return getItem.call(this, key);
    });
  }

  it.each([1, 2, 3])(
    "#151 重大3 (a): 確定の途中で世代の読み出しが1回（%i回目）だけ拒まれても、本人の記録を捨てず、POST が成功したら下書きを残し、読み込み直さない",
    async (nth) => {
      localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const operation = beginOwnArchive(client, USER, CASE);
      const ctx = context();
      refuseGenerationReadAt(nth);
      const settled = settleVerifiedCaseAccess(client, ctx, "notFound");
      vi.restoreAllMocks();
      expect(localStorage.getItem(DRAFT)).not.toBeNull();
      operation.succeeded();
      expect(await settled).toBe("confirmed");
      expect(localStorage.getItem(DRAFT)).not.toBeNull();
      expect(requestAccessLossReload).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["失敗", "failed"],
    ["時間切れ", "timeout"],
  ] as const)(
    "#151 重大3 (b)（%s）: 結果待ちの間にログインし直し、いまのログインで参加者なら、新しいセッションの下書きを残す。読み込み直しは求め、handedOff",
    async (_name, ending) => {
      if (ending === "timeout") vi.useFakeTimers({ shouldAdvanceTime: true });
      localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const recheck = respondRecheck("participant");
      const operation = beginOwnArchive(client, USER, CASE);
      const settled = settleVerifiedCaseAccess(client, context(), "notFound");
      localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      saveNewDraft();
      if (ending === "failed") operation.failed();
      else await vi.advanceTimersByTimeAsync(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
      expect(await settled).toBe("handedOff");
      await vi.waitFor(() => expect(recheck.count).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
      expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    },
  );

  it("#151 重大3 (b): 結果待ちの間にログインし直し、前の POST が失敗した後、いまのログインでも 404 なら、従来どおりその部屋の下書きを消す", async () => {
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const recheck = respondRecheck("notFound");
    const operation = beginOwnArchive(client, USER, CASE);
    const settled = settleVerifiedCaseAccess(client, context(), "notFound");
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveNewDraft();
    operation.failed();
    expect(await settled).toBe("handedOff");
    await vi.waitFor(() => expect(recheck.count).toBe(1));
    await vi.waitFor(() => expect(localStorage.getItem(DRAFT)).toBeNull());
  });

  it("#151 重大3 (b) 対照: 結果待ちの間にログインし直しても、前の POST が成功したら、下書きを残し、読み込み直さない", async () => {
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const recheck = respondRecheck("notFound");
    const operation = beginOwnArchive(client, USER, CASE);
    const settled = settleVerifiedCaseAccess(client, context(), "notFound");
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveNewDraft();
    operation.succeeded();
    expect(await settled).toBe("confirmed");
    expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(recheck.count).toBe(0);
  });
});

// #151 再レビュー（41134512）重大3・重大4・軽微2：本人のアーカイブの記録の判定を、確定ごとに1つの答えにそろえる。
// 重大3：成功済みの記録を照らす途中で世代の読み出しが回復しても、読み込み直しの要求・効果・復元の守りへの答えが食い違わない。
// 重大4：30秒の時間切れは操作の単位で確定し、いまのログインで確かめ直した喪失を、もう30秒待たせない（読み込み直しの5秒の中で効果を行う）。
// 軽微2：別のタブでの同じ人のログインし直しの後の本人の成功は、404 と成功のどちらが先でも同じ扱い（成功を使い、確かめ直さない）。
describe("#151 再レビュー（41134512）本人のアーカイブの記録の判定をそろえる", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";
  const CHANNEL = "internal-system:access-loss:v1";
  const NEW_DRAFT = "[UNIT_TEST]151再レビューの新しい下書き";
  const context = () => ({
    userId: USER,
    caseId: CASE,
    roomId: ROOM,
    generation: currentUserGeneration(client),
    period: currentLossPeriod(client, USER, CASE),
    since: Date.now(),
    login: captureLoginGeneration(),
  });
  const saveNewDraft = () =>
    localStorage.setItem(
      DRAFT,
      JSON.stringify({ body: NEW_DRAFT, updatedAt: Date.now() }),
    );
  const relogin = () =>
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
  function respondRecheck(answer: "participant" | "notFound") {
    const calls = { count: 0 };
    server.use(
      http.get("/api/cases/:caseId", () => {
        calls.count += 1;
        return answer === "participant"
          ? HttpResponse.json(caseSummary(N))
          : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]151再レビューの404");
      }),
    );
    return calls;
  }
  /** 世代を読む最初の n 回だけ、保存先の参照を拒む（その後は回復） */
  function refuseFirstGenerationReads(n: number) {
    const getItem = Storage.prototype.getItem;
    let reads = 0;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === GENERATION_KEY) {
        reads += 1;
        if (reads <= n)
          throw new DOMException("[UNIT_TEST]151拒否", "SecurityError");
      }
      return getItem.call(this, key);
    });
  }

  it("#151 再レビュー 重大3: 成功済みの記録を照らす途中で、世代の読み出しが2回拒まれ3回目に回復しても、答えは食い違わない（成功を使い、覆いを外す。読み込み直さず、確かめ直さず、下書きを残す）", async () => {
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const recheck = respondRecheck("notFound");
    beginOwnArchive(client, USER, CASE).succeeded();
    const ctx = context();
    relogin();
    saveNewDraft();
    refuseFirstGenerationReads(2);
    const settled = await settleVerifiedCaseAccess(client, ctx, "notFound");
    vi.restoreAllMocks();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe("confirmed");
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(recheck.count).toBe(0);
    expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });

  it.each([
    ["404 が先、成功が後", "lossFirst"],
    ["成功が先、404 が後", "successFirst"],
  ] as const)(
    "#151 再レビュー 軽微2（%s）: 別のタブで同じ人がログインし直した後の本人の成功は、順序に依らず成功として使う（確かめ直さず、読み込み直さず、合図を送らず、下書きを残す）",
    async (_name, order) => {
      localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const recheck = respondRecheck("notFound");
      const operation = beginOwnArchive(client, USER, CASE);
      const ctx = context();
      relogin();
      saveNewDraft();
      if (order === "successFirst") operation.succeeded();
      const settled = settleVerifiedCaseAccess(client, ctx, "notFound");
      if (order === "lossFirst") operation.succeeded();
      expect(await settled).toBe("confirmed");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(recheck.count).toBe(0);
      expect(requestAccessLossReload).not.toHaveBeenCalled();
      expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    },
  );

  it("#151 再レビュー 軽微2: 成功の記録は、参加し直した後の次の喪失を抑えない（次の 404 は従来どおり読み込み直し・下書きの消去）", async () => {
    beginOwnArchive(client, USER, CASE).succeeded();
    expect(await settleVerifiedCaseAccess(client, context(), "notFound")).toBe(
      "confirmed",
    );
    startCaseParticipationPeriod(client, USER, CASE);
    expect(await settleVerifiedCaseAccess(client, context(), "notFound")).toBe(
      "handedOff",
    );
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });

  it.each([
    ["404", "notFound", true],
    ["参加者", "participant", false],
  ] as const)(
    "#151 再レビュー 重大4（確かめ直しが%s）: 30秒の時間切れの後に、いまのログインで確かめ直した答えを、もう30秒待たせずにすぐ使う",
    async (_name, answer, erased) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const recheck = respondRecheck(answer);
      beginOwnArchive(client, USER, CASE);
      const settled = settleVerifiedCaseAccess(client, context(), "notFound");
      relogin();
      saveNewDraft();
      await vi.advanceTimersByTimeAsync(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
      expect(await settled).toBe("handedOff");
      await vi.waitFor(() => expect(recheck.count).toBe(1));
      // 読み込み直しの待ち（5秒）の中で済む：時計を30秒進めなくても、確かめ直しの答えの効果が出ている
      await vi.advanceTimersByTimeAsync(100);
      if (erased) {
        expect(localStorage.getItem(DRAFT)).toBeNull();
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
      } else {
        expect(localStorage.getItem(DRAFT)).toContain(NEW_DRAFT);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      }
      expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    },
  );

  it("#151 再レビュー 重大4: 時間切れは操作の単位。時間切れの後に届いた別の 404 も、もう30秒待たずにすぐ喪失として扱う", async () => {
    vi.useFakeTimers();
    beginOwnArchive(client, USER, CASE);
    expect(
      await (async () => {
        const first = settleVerifiedCaseAccess(client, context(), "notFound");
        await vi.advanceTimersByTimeAsync(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
        return first;
      })(),
    ).toBe("handedOff");
    startCaseParticipationPeriod(client, USER, CASE);
    localStorage.setItem(
      DRAFT,
      JSON.stringify({
        body: "[UNIT_TEST]151再参加の下書き",
        updatedAt: Date.now(),
      }),
    );
    const second = settleVerifiedCaseAccess(client, context(), "notFound");
    await vi.advanceTimersByTimeAsync(0);
    expect(await second).toBe("handedOff");
    expect(localStorage.getItem(DRAFT)).toBeNull();
  });
});
