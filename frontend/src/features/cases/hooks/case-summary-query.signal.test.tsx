// #391 AC-6（計画 plan391b の 5-1 節・8-2 節。#342 の計画レビュー1回目の重大1・#391 の計画レビュー1回目の重大1 の再発を防ぐ）：
// 案件の概要の通常の Query（useCaseSummary）は、中断の信号（Query の文脈の signal）を読まない。信号を読むと、S-17 を離れた（最後の観察者が外れた）
// ときに、S-17 の確かめ（verifyBySummaryRefetch）の取り直しが取り消され、喪失の確定・合図・下書きの消去が行われなくなる。
// 1. useCaseSummary が登録した取得の関数を、信号の読み取りを数える文脈で呼び、読み取りが0回であること
// 2. 本物の Query で取得を進め、最後の観察者を外した後も、取得が終わって、その答えが採用されること
// どちらも、今の main でも通る（今の動きを守るテスト）。S-17 を離れた後の確定・合図・下書きの消去は、既存の useCaseAccessLoss.after-unmount.test.tsx が確かめる。
// データはすべて架空（testuser_391_・[UNIT_TEST]）。
import {
  QueryClient,
  QueryClientProvider,
  type QueryFunction,
  type QueryFunctionContext,
  type QueryKey,
} from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { caseSummary } from "../../../test/case-handlers";
import { server } from "../../../test/server";
import { useCaseSummary } from "./useCases";

const N = 3912;
const CASE = caseSummary(N).id;
const USER = {
  id: "01JTESTUSER391000000000SG2",
  displayName: "testuser_391_summary",
  loginId: "testuser_391_summary",
};
const SUMMARY_KEY = ["cases", "summary", USER.id, CASE];

let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** 概要の取得。gates を先頭から使って保留する。題名は、何回目の応答か（答えが採用されたか）を見分ける */
function respondSummary() {
  const state = { calls: 0, gates: [] as Promise<void>[] };
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.calls += 1;
      const call = state.calls;
      const waiting = state.gates.shift();
      if (waiting !== undefined) await waiting;
      return HttpResponse.json(
        caseSummary(N, { title: `[UNIT_TEST]391概要の応答${call}` }),
      );
    }),
  );
  return state;
}

function isQueryFunction(
  value: unknown,
): value is QueryFunction<unknown, QueryKey> {
  return typeof value === "function";
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // useCaseSummary は、セッションのキャッシュの利用者で、キーを作る
  client.setQueryData(["auth", "session"], {
    user: USER,
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: null,
  });
});
afterEach(() => {
  client.clear();
});

describe("#391 AC-6 計画 8-2 概要の Query は、中断の信号を読まない", () => {
  it("#391 AC-6: useCaseSummary が登録した取得の関数は、信号を読まない（今の main でも通る）", async () => {
    respondSummary();
    const { result } = renderHook(() => useCaseSummary(CASE), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const queryFn = client
      .getQueryCache()
      .find({ queryKey: SUMMARY_KEY, exact: true })?.options.queryFn;
    if (!isQueryFunction(queryFn))
      throw new Error("[UNIT_TEST]391 取得の関数が登録されていません");
    const controller = new AbortController();
    let reads = 0;
    const context: QueryFunctionContext<QueryKey> = {
      client,
      queryKey: SUMMARY_KEY,
      meta: undefined,
      get signal() {
        reads += 1;
        return controller.signal;
      },
    };
    await queryFn(context);
    expect(reads).toBe(0);
  });

  it("#391 AC-6: 概要の取得の途中で、最後の観察者（S-17 の部品）を外しても、取得は終わり、答えがキャッシュに入る（今の main でも通る）", async () => {
    const summary = respondSummary();
    const held = gate();
    summary.gates.push(held.promise);
    const { unmount } = renderHook(() => useCaseSummary(CASE), { wrapper });
    await waitFor(() => expect(summary.calls).toBe(1));
    unmount();
    held.release();
    await waitFor(() =>
      expect(client.getQueryState(SUMMARY_KEY)).toMatchObject({
        status: "success",
        fetchStatus: "idle",
        data: { title: "[UNIT_TEST]391概要の応答1" },
      }),
    );
  });

  it("#391 AC-6: 取得済みの概要を取り直している途中で、最後の観察者を外しても、取り直しの答えが採用される（今の main でも通る）", async () => {
    const summary = respondSummary();
    const { result, unmount } = renderHook(() => useCaseSummary(CASE), {
      wrapper,
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const held = gate();
    summary.gates.push(held.promise);
    const refetching = client.refetchQueries({
      queryKey: SUMMARY_KEY,
      exact: true,
    });
    await waitFor(() => expect(summary.calls).toBe(2));
    unmount();
    held.release();
    await refetching;
    expect(client.getQueryState(SUMMARY_KEY)).toMatchObject({
      status: "success",
      fetchStatus: "idle",
      data: { title: "[UNIT_TEST]391概要の応答2" },
    });
  });
});
