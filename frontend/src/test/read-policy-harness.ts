// #391（計画 plan391b の 3〜5 節・8-5 節）：復元の覆いの間だけ、通常の読み取りの失敗（通信の失敗・時間切れ・5xx）を待たせる方針
// （access-loss の page-restore-read-policy）のテストの共通の準備。データはすべて架空（testuser_391_・[UNIT_TEST]）。
// - 方針は、main.tsx と同じく、auth の判定の関数（409 の後のセッションの確かめの要求か）を渡して登録する（installReadPolicyLikeMain）。
// - 覆い（守りの prepared）は、本物の守りに、架空の対象を1件持たせて、合成した pagehide で作る（coverWithRestoreGuard）。
//   合成した pagehide は、実際の bfcache の保存の証拠ではない。
// - 後始末（計画 8-5）：方針を先に、守りを後に解除する。test/setup.ts では登録しない。各テストの後に disposeReadPolicyWorld で解除する
//   （このファイルを読み込んだテストでは、各テストの後に自動で呼ぶ。手で先に呼んでもよい。解除は繰り返し呼べる）。
// - 処理の終わりは、外から分かる条件で待つ（afterLaterReadRoundTrip・trackSettled）。固定の回数のタスク・固定の待ち時間を、終わりの根拠にしない。
// 前提にした口（実装の担当へ。報告の一覧と同じ）：
//   features/access-loss（index）の installPageRestoreReadPolicy(options: {
//     isImmediateRequest: (request: { method: string; url: string }) => boolean;  // 真なら、その失敗を待たせない（失敗を受け取った時点で呼ぶ）
//   }): () => void（方針自身の解除。繰り返し呼べる）
//   features/auth（index）の isSessionUserConfirmationRequest(request: { method: string; url: string }): boolean
//   features/access-loss（index）の installPageRestoreGuard（#342 のまま）
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach } from "vitest";
import {
  installPageRestoreGuard,
  installPageRestoreReadPolicy,
} from "../features/access-loss";
import { getPageRestoreState } from "../features/access-loss/page-restore-guard";
import { isSessionUserConfirmationRequest } from "../features/auth";
import { apiClient } from "../services/api-client";
import { server } from "./server";

/** 覆いを作るための架空の利用者・案件（守りの対象の捕捉にだけ使う。通信はしない） */
const COVER_USER = {
  id: "01JTESTUSER391000000000CV1",
  displayName: "testuser_391_cover",
  loginId: "testuser_391_cover",
} as const;
const COVER_CASE = "01JTESTCASE391000000000CV01";

type PolicyOptions = Parameters<typeof installPageRestoreReadPolicy>[0];

const policies: (() => void)[] = [];
const guards: (() => void)[] = [];

/**
 * main.tsx と同じく、読み取りの失敗の方針を登録する（409 の後のセッションの確かめの要求を、待たせない）。
 * overrides は、判定の時点を確かめるテストだけが使う。返り値は方針の解除
 */
export function installReadPolicyLikeMain(
  overrides: Partial<PolicyOptions> = {},
): () => void {
  const dispose = installPageRestoreReadPolicy({
    isImmediateRequest: isSessionUserConfirmationRequest,
    ...overrides,
  });
  policies.push(dispose);
  return dispose;
}

/**
 * 本物の守りを、架空の対象1件で登録し、合成した pagehide で覆う（守りの状態は prepared）。pageshow は送らない（守りの確かめは始まらない）。
 * 返り値は、この守りだけの解除（解除すると、守りは idle を知らせる）
 */
export function coverWithRestoreGuard(): () => void {
  const client = new QueryClient();
  client.setQueryData(["auth", "session"], {
    user: { ...COVER_USER },
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: null,
  });
  const stop = installPageRestoreGuard({
    queryClient: client,
    verifySession: () => Promise.resolve("unknown"),
    onOtherUser: () => undefined,
    listTargets: () => [{ caseId: COVER_CASE, roomId: null }],
    contextOf: (userId, target) => ({
      userId,
      caseId: target.caseId,
      roomId: target.roomId,
      generation: 0,
      period: 0,
    }),
    verifyCase: () =>
      Promise.resolve({ verdict: "unverified", failureStatus: 0 }),
    settleCase: () => "unverified",
  });
  let stopped = false;
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    stop();
    client.clear();
  };
  guards.push(dispose);
  window.dispatchEvent(
    new PageTransitionEvent("pagehide", { persisted: true }),
  );
  if (getPageRestoreState() !== "prepared")
    throw new Error("[UNIT_TEST]391 準備の誤り：守りが覆いになっていません");
  return dispose;
}

/** 方針を先に、守りを後に、すべて解除する（計画 8-5） */
export function disposeReadPolicyWorld(): void {
  for (const dispose of policies.splice(0).reverse()) dispose();
  for (const dispose of guards.splice(0).reverse()) dispose();
}

afterEach(() => {
  disposeReadPolicyWorld();
});

/** 後から送る1往復の要求の行き先（テストの中だけの架空の API。本番の API には無い） */
const LATER_ROUND_TRIP_PATH = "/test-391/later-round-trip";

/**
 * 先に届いた失敗の「続きの処理」（応答のインターセプター・方針への受け渡し・判断）が終わるのを待つ。
 * 同じ apiClient で、成功する1往復を後から送り、その応答を受け取るまで待つ（先の応答の続きは、その前に終わっている）。
 * 画面を描くテストは、test/page-restore-harness.tsx の afterLaterRoundTrip（act つき）を使う
 */
export async function afterLaterReadRoundTrip(): Promise<void> {
  server.use(
    http.get(`/api${LATER_ROUND_TRIP_PATH}`, () => HttpResponse.json({})),
  );
  await apiClient.get(LATER_ROUND_TRIP_PATH);
}

/**
 * 信号（AbortSignal）の abort の聞き手の付け外しを記録する（#391 変異 T2・T17：後始末で聞き手を外したかを、外から確かめるため）。
 * active：付けたまま外していない abort の聞き手の数。touches：付け外しの呼び出しの回数（種類を問わない）。
 * 付け外しそのものは、元の信号の動きのまま行う
 */
export function trackAbortListeners(signal: AbortSignal): {
  active: () => number;
  touches: () => number;
} {
  const active = new Set<EventListenerOrEventListenerObject>();
  let touches = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  Object.defineProperty(signal, "addEventListener", {
    configurable: true,
    value: (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) => {
      touches += 1;
      // 聞き手が null の付け外しは、元の信号でも何もしない
      if (listener === null) return;
      if (type === "abort") active.add(listener);
      add(type, listener, options);
    },
  });
  Object.defineProperty(signal, "removeEventListener", {
    configurable: true,
    value: (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions,
    ) => {
      touches += 1;
      if (listener === null) return;
      if (type === "abort") active.delete(listener);
      remove(type, listener, options);
    },
  });
  return { active: () => active.size, touches: () => touches };
}

export type Settled<T> =
  | { state: "pending" }
  | { state: "resolved"; value: T }
  | { state: "rejected"; error: unknown };

/** 約束（Promise）の決着を記録する（決着しないことを確かめるため。拒否は記録するだけで、もみ消さない：テストが必ず中身を確かめる） */
export function trackSettled<T>(promise: Promise<T>): {
  current: () => Settled<T>;
  done: Promise<Settled<T>>;
} {
  let settled: Settled<T> = { state: "pending" };
  const done = promise.then(
    (value) => {
      settled = { state: "resolved", value };
      return settled;
    },
    (error: unknown) => {
      settled = { state: "rejected", error };
      return settled;
    },
  );
  return { current: () => settled, done };
}
