import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import {
  apiClient,
  setUnauthenticatedHandler,
  type ApiError,
} from "./api-client";

const server = setupServer(
  http.get("*/api/fail", () =>
    HttpResponse.json(
      { code: "CONFLICT", message: "競合しました" },
      { status: 409 },
    ),
  ),
  http.get("*/api/plain", () => new HttpResponse("oops", { status: 500 })),
  http.get("*/api/auth", () =>
    HttpResponse.json(
      { code: "UNAUTHENTICATED", message: "ログインしてください" },
      { status: 401 },
    ),
  ),
  http.get("*/api/network", () => HttpResponse.error()),
);

beforeAll(() => {
  // テスト用の画面の場所と同じドメインにそろえる（別のドメインだと、ブラウザの通信の制限で止められる）
  apiClient.defaults.baseURL = `${window.location.origin}/api`;
  server.listen();
});
afterAll(() => server.close());

const fail = (path: string) =>
  apiClient.get(path).then(
    () => {
      throw new Error("成功してはいけない");
    },
    (e: ApiError) => e,
  );

describe("API通信の共通部分（C-46）", () => {
  it("サーバーのエラーコードとメッセージを共通の形にする", async () => {
    expect(await fail("/fail")).toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: "競合しました",
    });
  });

  it("形式の違うエラーは UNKNOWN_ERROR にする", async () => {
    expect(await fail("/plain")).toMatchObject({
      status: 500,
      code: "UNKNOWN_ERROR",
    });
  });

  it("通信できない場合は NETWORK_ERROR にする", async () => {
    expect(await fail("/network")).toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
  });

  it("401では登録した処理を1回呼び、失敗として返す", async () => {
    let called = 0;
    setUnauthenticatedHandler(() => {
      called += 1;
    });
    expect(await fail("/auth")).toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });
    expect(called).toBe(1);
  });

  it("リクエストIDを付けて送る", async () => {
    let requestId: string | null = null;
    server.use(
      http.get("*/api/echo", ({ request }) => {
        requestId = request.headers.get("X-Request-Id");
        return HttpResponse.json({});
      }),
    );
    await apiClient.get("/echo");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

// #391 変異 T10・T11（絞ったミューテーションの判定 reports/mutation-runs/2026-11-29-pr391/judgement.md の表。AC-4）：
// 失敗の本文に code・message が無いときの共通の形。#391 で変換の処理（rejectAsApiError）を共通の口にしたので、#391 の前と同じ形を保つことを確かめる
// （AC-4：通常時の失敗を維持する）。画面は ApiError の message を表示するので、既定の文も形の一部として確かめる。
// 方針は登録しない（待たせない通常の失敗）。データはすべて架空（[UNIT_TEST]）。
describe("#391 変異 T10・T11 AC-4：本文に code・message が無い HTTP の失敗の共通の形", () => {
  it("#391 変異 T10 AC-4: 失敗の本文が JSON の null（503）でも、元の状態・UNKNOWN_ERROR・既定の文「エラーが発生しました」の共通の形で返す", async () => {
    server.use(
      http.get("*/api/null-body", () =>
        HttpResponse.json(null, { status: 503 }),
      ),
    );
    // 準備の確かめ：失敗の本文は、axios に null として届いている（状態で失敗にしない設定で読む）
    const raw = await apiClient.get("/null-body", {
      validateStatus: () => true,
    });
    expect(raw.status).toBe(503);
    expect(raw.data).toBeNull();
    expect(await fail("/null-body")).toMatchObject({
      status: 503,
      code: "UNKNOWN_ERROR",
      message: "エラーが発生しました",
    });
  });

  it.each([
    ["本文が JSON でない（500）", "/plain", 500, "UNKNOWN_ERROR"],
    [
      "本文が code だけで message が無い（503）",
      "/code-only",
      503,
      "[UNIT_TEST]391コードだけ",
    ],
  ])(
    "#391 変異 T11 AC-4: %sなら、文は既定の「エラーが発生しました」（通信の失敗の文・空の文にしない）",
    async (_label, path, status, code) => {
      server.use(
        http.get("*/api/code-only", () =>
          HttpResponse.json(
            { code: "[UNIT_TEST]391コードだけ" },
            { status: 503 },
          ),
        ),
      );
      expect(await fail(path)).toMatchObject({
        status,
        code,
        message: "エラーが発生しました",
      });
    },
  );
});
