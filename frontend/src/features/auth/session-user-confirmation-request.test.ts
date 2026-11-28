// #391 AC-5（計画 plan391b の 5-3 節、8-1 の「authの判定」、計画レビュー2回目の軽微3）：409 の後のセッションの確かめの要求を見分ける
// isSessionUserConfirmationRequest(request)。真になるのは、409 の後の確かめ（confirmSessionUserAfterMismatch）が進行中で、
// かつ、要求が GET のセッションの取得のパスのときだけ。読み取りの失敗の方針が、失敗を受け取った時点で呼び、真なら待たせない。
// 送った時の印では見分けない（確かめの間に失敗した、同じパスの GET は、すべて真）。
// 軽微3：期待のパス（/auth/session）は、本番の定数から作らず、ここにリテラルで書く。url は baseURL を除いた値（api-client が渡す形）。
// データはすべて架空（testuser_391_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：features/auth/session-user-mismatch-handler.ts（と auth の index）の
//   isSessionUserConfirmationRequest(request: { method: string; url: string }): boolean
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../../test/server";
import { fetchSession } from "./api/auth-api";
import * as auth from "./index";
import {
  confirmSessionUserAfterMismatch,
  createSessionUserMismatchHandler,
  isSessionUserConfirmationRequest,
} from "./session-user-mismatch-handler";

const USER = {
  id: "01JTESTUSER391000000000CR1",
  displayName: "testuser_391_confirm",
  loginId: "testuser_391_confirm",
};
const SESSION = {
  user: USER,
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
};
const SESSION_GET = { method: "get", url: "/auth/session" };

let client: QueryClient;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** セッションの取得を保留する（409 の後の確かめを、進行中のままにする） */
function holdSession(answer: "ok" | "network") {
  const held = gate();
  const state = { calls: 0 };
  server.use(
    http.get("/api/auth/session", async () => {
      state.calls += 1;
      await held.promise;
      return answer === "ok"
        ? HttpResponse.json(SESSION)
        : HttpResponse.error();
    }),
  );
  return { ...held, state };
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryDefaults(["auth", "session"], { queryFn: fetchSession });
  client.setQueryData(["auth", "session"], SESSION);
  createSessionUserMismatchHandler({
    queryClient: client,
    onOtherUser: vi.fn(),
  });
});
afterEach(() => {
  client.clear();
});

describe("#391 AC-5 計画 8-1 authの判定 isSessionUserConfirmationRequest", () => {
  it("#391 AC-5: auth の公開口（index）から、同じ関数を公開する", () => {
    expect(typeof auth.isSessionUserConfirmationRequest).toBe("function");
    expect(auth.isSessionUserConfirmationRequest).toBe(
      isSessionUserConfirmationRequest,
    );
  });

  it("#391 AC-5: 409 の後の確かめが進行中でなければ、GET /auth/session でも偽", () => {
    expect(isSessionUserConfirmationRequest(SESSION_GET)).toBe(false);
  });

  it.each(["ok", "network"] as const)(
    "#391 AC-5: 確かめの進行中は GET /auth/session だけが真で、確かめが終われば（取り直しが %s）、また偽",
    async (answer) => {
      const held = holdSession(answer);
      const confirming = confirmSessionUserAfterMismatch();
      await vi.waitFor(() => expect(held.state.calls).toBe(1));
      expect(isSessionUserConfirmationRequest(SESSION_GET)).toBe(true);
      held.release();
      await confirming;
      expect(isSessionUserConfirmationRequest(SESSION_GET)).toBe(false);
    },
  );

  it.each([
    ["別のメソッド（post）", { method: "post", url: "/auth/session" }],
    ["別のメソッド（head）", { method: "head", url: "/auth/session" }],
    [
      "似た別のパス（/auth/sessions）",
      { method: "get", url: "/auth/sessions" },
    ],
    [
      "下の階層のパス（/auth/session/extra）",
      { method: "get", url: "/auth/session/extra" },
    ],
    ["ログイン（/auth/login）", { method: "get", url: "/auth/login" }],
    [
      "案件の概要（/cases/[UNIT_TEST]391）",
      { method: "get", url: "/cases/[UNIT_TEST]391" },
    ],
  ])("#391 AC-5: 確かめの進行中でも、%sは偽", async (_label, request) => {
    const held = holdSession("ok");
    const confirming = confirmSessionUserAfterMismatch();
    await vi.waitFor(() => expect(held.state.calls).toBe(1));
    expect(isSessionUserConfirmationRequest(request)).toBe(false);
    // 対照：同じ時点で、GET /auth/session は真
    expect(isSessionUserConfirmationRequest(SESSION_GET)).toBe(true);
    held.release();
    await confirming;
  });
});
