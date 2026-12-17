// #151 AC-13 R3（レビュー4回目）：ログインの世代。ログインが成功するたびに、同じ端末のタブが共有する保存先の世代を新しくする
// （別のタブでログインし直したことを、元のタブが、前のセッションで始めた操作の結果を扱う直前に見分けるため）。データは架空。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TEST_LOGIN_ID,
  TEST_PASSWORD,
  TEST_USER,
} from "../../test/auth-handlers";
import { server } from "../../test/server";
import { useLogin } from "./hooks/useLogin";
import { readLoginGeneration, renewLoginGeneration } from "./login-generation";

const SESSION = {
  user: TEST_USER,
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#151 AC-13 R3 ログインの世代", () => {
  it("#151 AC-13 R3: 新しくするたびに、前と違う世代になる（推測しにくい乱数）", () => {
    expect(readLoginGeneration()).toBeNull();
    renewLoginGeneration();
    const first = readLoginGeneration();
    renewLoginGeneration();
    const second = readLoginGeneration();
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
    // 別のタブ・再読み込みの後も同じ保存先を読む（名前を変えると、前の版で始めた操作と見分けられなくなる）
    expect(localStorage.getItem("internal-system:login-generation:v1")).toBe(
      second,
    );
  });

  it("#151 AC-13 R3: ログインが成功すると、セッションを書き込む前に世代を新しくする", async () => {
    renewLoginGeneration();
    const before = readLoginGeneration();
    const client = new QueryClient();
    let generationAtPublish: string | null | undefined;
    client.getQueryCache().subscribe((event) => {
      if (event.type === "added" || event.type === "updated")
        generationAtPublish ??= readLoginGeneration();
    });
    server.use(http.post("/api/auth/login", () => HttpResponse.json(SESSION)));
    const { result } = renderHook(() => useLogin(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children),
    });
    await result.current({ loginId: TEST_LOGIN_ID, password: TEST_PASSWORD });
    expect(readLoginGeneration()).not.toBe(before);
    expect(generationAtPublish).toBe(readLoginGeneration());
  });

  it("#151 AC-13 R3: ログインが失敗したら、世代を変えない", async () => {
    renewLoginGeneration();
    const before = readLoginGeneration();
    server.use(
      http.post("/api/auth/login", () =>
        HttpResponse.json(
          { code: "INVALID_CREDENTIALS", message: "[UNIT_TEST]失敗" },
          { status: 401 },
        ),
      ),
    );
    const { result } = renderHook(() => useLogin(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          children,
        ),
    });
    await expect(
      result.current({ loginId: TEST_LOGIN_ID, password: TEST_PASSWORD }),
    ).rejects.toBeDefined();
    expect(readLoginGeneration()).toBe(before);
  });

  it("#151 AC-13 R3: 保存先の参照を拒まれる端末では、読むたびに同じ値になる（見分けは、これまでのセッションの Query と利用者 ID に戻る）", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("[UNIT_TEST]拒否", "SecurityError");
    });
    const first = readLoginGeneration();
    expect(first).not.toBeNull();
    expect(readLoginGeneration()).toBe(first);
  });

  it.each([
    ["型の誤り", () => new TypeError("[UNIT_TEST]想定外")],
    [
      "参照の拒否ではない DOMException",
      () => new DOMException("[UNIT_TEST]状態", "InvalidStateError"),
    ],
    [
      "名前だけが同じ、DOMException ではない失敗",
      () =>
        Object.assign(new Error("[UNIT_TEST]名前だけ"), {
          name: "SecurityError",
        }),
    ],
  ])(
    "#151 AC-13 R3: 保存先のそのほかの失敗（%s）は、もみ消さずに投げる",
    (_label, makeError) => {
      const error = makeError();
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw error;
      });
      expect(() => readLoginGeneration()).toThrow(error);
    },
  );

  it("#151 AC-13 R3: 書けなくても、前の世代は消して（見分けられる状態にして）、失敗を報告する", () => {
    renewLoginGeneration();
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => {});
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("[UNIT_TEST]容量", "QuotaExceededError");
    });
    renewLoginGeneration();
    expect(readLoginGeneration()).toBeNull();
    expect(reported).toHaveBeenCalledTimes(1);
  });
});
