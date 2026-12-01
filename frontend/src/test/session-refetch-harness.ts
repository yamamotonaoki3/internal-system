// #355：セッションの取得の成功・失敗・保留を、架空の応答だけで切り替える。
import { QueryClient } from "@tanstack/react-query";
import { act } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { fetchSession, type SessionInfo } from "../features/auth/api/auth-api";
import { apiClient } from "../services/api-client";
import { server } from "./server";

export const SESSION_355: SessionInfo = {
  user: {
    id: "01JTESTUSER355000000000001",
    displayName: "testuser_355_001",
    loginId: "testuser_355_001",
  },
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
};

export type SessionAnswer355 = "success" | "network" | "invalid" | number;

export function sessionResponse355(
  answer: SessionAnswer355,
  session: SessionInfo = SESSION_355,
): Response {
  if (answer === "success") return HttpResponse.json(session);
  if (answer === "network") return HttpResponse.error();
  if (answer === "invalid") return HttpResponse.json({ user: { id: 355 } });
  return HttpResponse.json(
    {
      code: answer === 401 ? "UNAUTHENTICATED" : "CONFLICT",
      message: "[UNIT_TEST]355セッションの取得の失敗",
    },
    { status: answer },
  );
}

export function respondSession355(session: SessionInfo = SESSION_355) {
  const world: {
    answer: SessionAnswer355;
    holds: Promise<void>[];
    calls: number;
  } = { answer: "success", holds: [], calls: 0 };
  server.use(
    http.get("/api/auth/session", async () => {
      world.calls += 1;
      // 応答と保留は到達順に割り当て、保留中の設定変更で先の要求の答えを変えない。
      const answer = world.answer;
      const hold = world.holds.shift();
      if (hold !== undefined) await hold;
      return sessionResponse355(answer, session);
    }),
  );
  return world;
}

export function newSessionClient355(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryDefaults(["auth", "session"], { queryFn: fetchSession });
  return client;
}

export function deferred355() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** 失敗そのものを検査する契約テスト用。成功は、その場でテストの失敗にする。 */
export function failureOf355(request: Promise<unknown>): Promise<unknown> {
  return request.then(
    () => {
      throw new Error("[UNIT_TEST]355失敗を返すはずの要求が成功しました");
    },
    (error: unknown) => error,
  );
}

/** 先の応答の後の処理が進んだことを、同じ通信の入口での次の往復で待つ。 */
export async function afterSessionRoundTrip355(): Promise<void> {
  const path = "/test/session-trust-355/later-round-trip";
  server.use(http.get(`/api${path}`, () => HttpResponse.json({})));
  await act(async () => {
    await apiClient.get(path);
  });
}
