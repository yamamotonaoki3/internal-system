// #151（レビュー3回目 T3・U2）：本人のアーカイブの結果待ちと、復元の守り（「戻る」）・ほかのタブからの合図。
// T3：確かめが 404 でも、本人の成功待ちなら覆いを持ったまま結果を待ち、成功なら外し（中身は捨ててある・下書きは残る）、失敗・時間切れなら読み込み直しに渡す。
// U2：合図による読み込み直しも、本人の結果を待つ。データは架空。
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPageRestoreGuard } from "../access-loss";
import { requestAccessLossReload } from "../access-loss/reload-after-access-loss";
import {
  attachPageRestoreSurface,
  getPageRestoreState,
} from "../access-loss/page-restore-guard";
import { authKeys } from "../auth";
import { TEST_USER } from "../../test/auth-handlers";
import {
  caseDetail,
  caseId as caseIdOf,
  caseRoomId,
  caseSummary,
} from "../../test/case-handlers";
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
