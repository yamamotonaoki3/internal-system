// #391 AC-5・AC-6（計画 plan391b の 5-1 節、8-1 の「直接確認」、計画レビュー2回目の軽微3）：セッションの通常の取得 fetchSession() と、
// 守りの直接の確かめ専用の取得 fetchSessionForVerification() を分ける。
//   - 通常の取得の引数は変えない（Query の文脈を受け取らない。信号を読まないことは session-query.signal.test.tsx）
//   - 専用の取得は readFailureMode: "immediate" で送る：読み取りの失敗の方針が登録されていても、方針に渡さず、すぐに失敗を返す
//   - 接続先（GET /api/auth/session）と応答の検証は、通常の取得と同じ（軽微3：パスは本番の定数から作らず、ここにリテラルで書く）
// 方針は、ここではテストの差し替え（呼ばれたら、判断を待たせる）。データはすべて架空（testuser_391_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：features/auth/api/auth-api.ts の fetchSessionForVerification(): Promise<SessionInfo>、
//   services/api-client.ts の setReadFailurePolicy（api-client.restore.test.ts の冒頭）
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setReadFailurePolicy } from "../../../services/api-client";
import {
  afterLaterReadRoundTrip,
  trackSettled,
} from "../../../test/read-policy-harness";
import { server } from "../../../test/server";
import { fetchSession, fetchSessionForVerification } from "./auth-api";

const USER = {
  id: "01JTESTUSER391000000000AV1",
  displayName: "testuser_391_verify",
  loginId: "testuser_391_verify",
};
const SESSION = {
  user: USER,
  permissions: ["perm.audit_log.view"],
  mustChangePassword: false,
  reauthenticatedAt: null,
};

type Answer = "ok" | "network" | "503" | "invalid";

function respondSession(answers: Answer[]) {
  const seen: { method: string; path: string }[] = [];
  server.use(
    http.all("/api/*", ({ request }) => {
      seen.push({
        method: request.method,
        path: new URL(request.url).pathname,
      });
      switch (answers.shift() ?? "ok") {
        case "network":
          return HttpResponse.error();
        case "503":
          return HttpResponse.json(
            { code: "SERVICE_UNAVAILABLE", message: "[UNIT_TEST]391失敗" },
            { status: 503 },
          );
        case "invalid":
          return HttpResponse.json({ user: { id: 391 } });
        case "ok":
          return HttpResponse.json(SESSION);
      }
    }),
  );
  return seen;
}

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

/** 呼ばれたら判断を待たせる方針（呼ばれた要求を記録する）。release で、待たせた要求を元の失敗で返す */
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

describe("#391 AC-5 軽微3 専用の取得の接続先と応答の検証は、通常の取得と同じ", () => {
  it("#391 AC-5 軽微3: 通常の取得も専用の取得も、GET /api/auth/session に送り、同じ形の答え（権限を含む）を返す", async () => {
    const seen = respondSession(["ok", "ok"]);
    const normal = await fetchSession();
    const verification = await fetchSessionForVerification();
    expect(seen).toEqual([
      { method: "GET", path: "/api/auth/session" },
      { method: "GET", path: "/api/auth/session" },
    ]);
    expect(verification).toEqual(normal);
    expect(verification.user.id).toBe(USER.id);
    expect(verification.permissions).toEqual(["perm.audit_log.view"]);
  });

  it("#391 AC-5: 専用の取得も、応答が契約に合わなければ（検証の失敗）、API の失敗でない例外で拒否する", async () => {
    respondSession(["invalid"]);
    const outcome = await trackSettled(fetchSessionForVerification()).done;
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
    ["503", "503", { status: 503, code: "SERVICE_UNAVAILABLE" }],
  ] as [string, Answer, object][])(
    "#391 AC-5: 方針が登録されていても、専用の取得の%sは、方針に渡さず、すぐにその失敗で返る",
    async (_label, answer, expected) => {
      respondSession([answer]);
      const policy = registerHoldingPolicy();
      await expect(fetchSessionForVerification()).rejects.toMatchObject(
        expected,
      );
      expect(policy.requests).toEqual([]);
    },
  );

  it("#391 AC-5（対照）: 通常の取得の通信の失敗は、方針に { method: get, url: /auth/session } で渡され、判断が出るまで決着しない", async () => {
    respondSession(["network"]);
    const policy = registerHoldingPolicy();
    const request = trackSettled(fetchSession());
    await vi.waitFor(() => expect(policy.requests).toHaveLength(1));
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    expect(policy.requests[0]?.method.toLowerCase()).toBe("get");
    expect(policy.requests[0]?.url).toBe("/auth/session");
    policy.release();
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 0, code: "NETWORK_ERROR" },
    });
  });
});
