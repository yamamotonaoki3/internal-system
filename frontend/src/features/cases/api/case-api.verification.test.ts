// #391 AC-5・AC-6（計画 plan391b の 5-1 節、8-1 の「直接確認」）：案件の概要の通常の取得 fetchCaseSummary(caseId) と、
// 守り・見張り・中継の直接の確かめ専用の取得 fetchCaseSummaryForVerification(caseId) を分ける。
//   - 通常の取得の引数は変えない（Query の文脈を受け取らない。信号を読まないことは hooks/case-summary-query.signal.test.tsx）
//   - 専用の取得は readFailureMode: "immediate" で送る：読み取りの失敗の方針が登録されていても、方針に渡さず、すぐに失敗を返す
//   - 接続先（GET /api/cases/:caseId。ID は URL の部品として符号化）と応答の検証は、通常の取得と同じ（期待のパスはリテラルで書く）
// 方針は、ここではテストの差し替え（呼ばれたら、判断を待たせる）。データはすべて架空（testuser_391_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：features/cases/api/case-api.ts の fetchCaseSummaryForVerification(caseId: string): Promise<CaseSummary>、
//   services/api-client.ts の setReadFailurePolicy（api-client.restore.test.ts の冒頭）
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setReadFailurePolicy } from "../../../services/api-client";
import { caseSummary } from "../../../test/case-handlers";
import {
  afterLaterReadRoundTrip,
  trackSettled,
} from "../../../test/read-policy-harness";
import { server } from "../../../test/server";
import { fetchCaseSummary, fetchCaseSummaryForVerification } from "./case-api";

/** URL の部品として符号化が要る、架空の案件の ID */
const ODD_CASE_ID = "[UNIT_TEST]391/case x";
const ENCODED_PATH = "/api/cases/%5BUNIT_TEST%5D391%2Fcase%20x";

type Answer = "ok" | "network" | "500" | "invalid";

function respondSummary(answers: Answer[]) {
  const seen: { method: string; path: string }[] = [];
  server.use(
    http.all("/api/cases/*", ({ request }) => {
      seen.push({
        method: request.method,
        path: new URL(request.url).pathname,
      });
      switch (answers.shift() ?? "ok") {
        case "network":
          return HttpResponse.error();
        case "500":
          return HttpResponse.json(
            { code: "INTERNAL_ERROR", message: "[UNIT_TEST]391失敗" },
            { status: 500 },
          );
        case "invalid":
          return HttpResponse.json({ id: 391, isParticipant: "yes" });
        case "ok":
          return HttpResponse.json(caseSummary(391, { id: ODD_CASE_ID }));
      }
    }),
  );
  return seen;
}

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

function registerHoldingPolicy() {
  const requests: { method: string; url: string }[] = [];
  const decisions: ((decision: "rejectOriginal") => void)[] = [];
  const dispose = setReadFailurePolicy((request) => {
    requests.push({ method: request.method, url: request.url });
    return new Promise((resolve) => {
      decisions.push(resolve);
    });
  });
  disposers.push(dispose);
  return {
    requests,
    release: () => {
      for (const decide of decisions.splice(0)) decide("rejectOriginal");
    },
  };
}

describe("#391 AC-5 専用の取得の接続先と応答の検証は、通常の取得と同じ", () => {
  it("#391 AC-5: 通常の取得も専用の取得も、ID を符号化した GET /api/cases/:caseId に送り、同じ形の答えを返す", async () => {
    const seen = respondSummary(["ok", "ok"]);
    const normal = await fetchCaseSummary(ODD_CASE_ID);
    const verification = await fetchCaseSummaryForVerification(ODD_CASE_ID);
    expect(seen).toEqual([
      { method: "GET", path: ENCODED_PATH },
      { method: "GET", path: ENCODED_PATH },
    ]);
    expect(verification).toEqual(normal);
    expect(verification.id).toBe(ODD_CASE_ID);
  });

  it("#391 AC-5: 専用の取得も、応答が契約に合わなければ（検証の失敗）、API の失敗でない例外で拒否する", async () => {
    respondSummary(["invalid"]);
    const outcome = await trackSettled(
      fetchCaseSummaryForVerification(ODD_CASE_ID),
    ).done;
    expect(outcome.state).toBe("rejected");
    expect(outcome).not.toMatchObject({
      error: { status: expect.any(Number) },
    });
    // 応答の検証の失敗（Zod の検証の例外。項目ごとの問題を持つ）
    expect(outcome).toMatchObject({ error: { issues: expect.any(Array) } });
  });
});

describe("#391 AC-5 計画 8-1 直接確認：専用の取得は、読み取りの失敗の方針に渡さない", () => {
  it.each([
    ["通信の失敗", "network", { status: 0, code: "NETWORK_ERROR" }],
    ["500", "500", { status: 500, code: "INTERNAL_ERROR" }],
  ] as [string, Answer, object][])(
    "#391 AC-5: 方針が登録されていても、専用の取得の%sは、方針に渡さず、すぐにその失敗で返る",
    async (_label, answer, expected) => {
      respondSummary([answer]);
      const policy = registerHoldingPolicy();
      await expect(
        fetchCaseSummaryForVerification(ODD_CASE_ID),
      ).rejects.toMatchObject(expected);
      expect(policy.requests).toEqual([]);
    },
  );

  it("#391 AC-5（対照）: 通常の取得の通信の失敗は、方針に渡され、判断が出るまで決着しない", async () => {
    respondSummary(["network"]);
    const policy = registerHoldingPolicy();
    const request = trackSettled(fetchCaseSummary(ODD_CASE_ID));
    await vi.waitFor(() => expect(policy.requests).toHaveLength(1));
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    expect(policy.requests[0]?.method.toLowerCase()).toBe("get");
    expect(policy.requests[0]?.url).toBe(
      "/cases/%5BUNIT_TEST%5D391%2Fcase%20x",
    );
    policy.release();
    expect((await request.done).state).toBe("rejected");
  });
});
