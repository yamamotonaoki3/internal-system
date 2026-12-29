// #551（151-b）案件の資格の確かめで、案件がアーカイブされた答え（概要の archived: true）を、資格の喪失・参加者と取り違えないこと。
// 期待値は case-access-verification.ts の判定の種類（archived：資格を失ったのではないので、読み込み直しも下書きの消去もしない）と、
// 復元の守りへの渡し方（withFailureStatus では archived を lost に読み替えて、保守的に隠して読み込み直す）から決める。
// キャッシュに概要の Query が無いことは、喪失の証拠にしない（確かめられない）。
// 概要の archived は、後の版のサーバーが返すための項目で、この試験では MSW の応答で作る。データはすべて架空（[UNIT_TEST]）。
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseSummary, outsiderSummary } from "../../test/case-handlers";
import { server } from "../../test/server";
import { fetchCaseSummary } from "./api/case-api";
import { caseKeys } from "./api/query-keys";
import {
  verifyBySummaryFetch,
  verifyBySummaryRefetchWithAnswer,
} from "./case-access-verification";

vi.mock("../access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isUserSwitchReloadRequested: vi.fn(() => false),
}));

const N = 551;
const CASE_ID = caseSummary(N).id;
const USER_ID = "01JTESTMEMBER5510000000A01";
const SUMMARY_KEY = caseKeys.summary(USER_ID, CASE_ID);

type Shape = "archived" | "participant" | "outsider";

function summaryOf(shape: Shape) {
  switch (shape) {
    case "archived":
      return { ...caseSummary(N), archived: true };
    case "participant":
      return caseSummary(N);
    case "outsider":
      return outsiderSummary(N);
  }
}

/** 概要の応答。answers を順に返し、最後のものを繰り返す */
function respondSummary(answers: Shape[]) {
  const state = { calls: 0 };
  server.use(
    http.get("/api/cases/:caseId", () => {
      const shape = answers[Math.min(state.calls, answers.length - 1)];
      state.calls += 1;
      if (shape === undefined) throw new Error("応答がありません");
      return HttpResponse.json(summaryOf(shape));
    }),
  );
  return state;
}

let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
});
afterEach(() => {
  client.clear();
});

/** 画面が概要を取得済みの状態（参加者として見ていた） */
async function primeSummaryQuery() {
  await client.fetchQuery({
    queryKey: SUMMARY_KEY,
    queryFn: () => fetchCaseSummary(CASE_ID),
  });
}

describe("#551 S-17 の確かめ（概要の取り直し）", () => {
  it("#551 C-245: 取り直した概要が archived: true なら、答えは archived（参加者・喪失にしない）。答えはその概要", async () => {
    const summary = respondSummary(["participant", "archived"]);
    await primeSummaryQuery();
    const result = await verifyBySummaryRefetchWithAnswer(client, SUMMARY_KEY);
    expect(summary.calls).toBe(2);
    expect(result.verdict).toBe("archived");
    expect(result.answer).toEqual({ ...caseSummary(N), archived: true });
  });

  it("#551 対照: 取り直した概要が参加者なら participant、非参加なら lost", async () => {
    respondSummary(["participant", "participant", "outsider"]);
    await primeSummaryQuery();
    expect(
      (await verifyBySummaryRefetchWithAnswer(client, SUMMARY_KEY)).verdict,
    ).toBe("participant");
    expect(
      (await verifyBySummaryRefetchWithAnswer(client, SUMMARY_KEY)).verdict,
    ).toBe("lost");
  });

  it("#551 #308: 概要の Query がキャッシュに無いときは、取得せず、確かめられない（unverified。答えは無い）。不在を喪失の証拠にしない", async () => {
    const summary = respondSummary(["outsider"]);
    const result = await verifyBySummaryRefetchWithAnswer(client, SUMMARY_KEY);
    expect(result).toEqual({ verdict: "unverified", answer: undefined });
    expect(summary.calls).toBe(0);
  });
});

describe("#551 画面の外の確かめ（概要の直接の取得）", () => {
  it("#551 C-245: 概要が archived: true なら、答えは archived（参加者・喪失にしない）", async () => {
    const summary = respondSummary(["archived"]);
    await expect(verifyBySummaryFetch(CASE_ID)).resolves.toBe("archived");
    expect(summary.calls).toBe(1);
  });

  it("#551 C-245: 復元の守りへの答え（withFailureStatus）では、archived を lost に読み替え、状態は成功（null）", async () => {
    respondSummary(["archived"]);
    await expect(
      verifyBySummaryFetch(CASE_ID, { withFailureStatus: true }),
    ).resolves.toEqual({ verdict: "lost", failureStatus: null });
  });

  it("#551 対照: 参加者・非参加の概要は、withFailureStatus でもそのまま（participant・lost）", async () => {
    respondSummary(["participant", "outsider"]);
    await expect(
      verifyBySummaryFetch(CASE_ID, { withFailureStatus: true }),
    ).resolves.toEqual({ verdict: "participant", failureStatus: null });
    await expect(
      verifyBySummaryFetch(CASE_ID, { withFailureStatus: true }),
    ).resolves.toEqual({ verdict: "lost", failureStatus: null });
  });
});
