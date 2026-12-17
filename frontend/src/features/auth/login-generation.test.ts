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
import {
  captureLoginGeneration,
  isSameLoginGeneration,
  readLoginGeneration,
  renewLoginGeneration,
} from "./login-generation";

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

// #151（レビュー5回目 重大1）：確かめ・操作を始めるときの世代の控えと、戻せない処理の直前の照合。
// 記録なし（null）同士を同じログインと見なさない（別のタブのログインで世代の書き込みだけが失敗した場合と見分けられないため）。
const GENERATION_KEY = "internal-system:login-generation:v1";

describe("#151 レビュー5回目 重大1 世代の控えと照合", () => {
  it("#151 重大1: 記録が無ければ、控えるときに新しい世代を書き、その値を控える。記録があれば書き換えない", () => {
    const captured = captureLoginGeneration();
    expect(captured).toMatch(/^[0-9a-f]{32}$/);
    expect(localStorage.getItem(GENERATION_KEY)).toBe(captured);
    expect(captureLoginGeneration()).toBe(captured);
    expect(isSameLoginGeneration(captured)).toBe(true);
  });

  it("#151 重大1: 控えた後に、別のタブがログインし直した・世代を消した後の書き込みに失敗したら、同じログインと見なさない", () => {
    const captured = captureLoginGeneration();
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-other-tab");
    expect(isSameLoginGeneration(captured)).toBe(false);
    localStorage.removeItem(GENERATION_KEY);
    expect(isSameLoginGeneration(captured)).toBe(false);
  });

  it("#151 重大1: 控えるときに世代を書けなければ null を控え、失敗を報告する。null は、記録なしのままでも同じログインと見なさない", () => {
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => {});
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("[UNIT_TEST]容量", "QuotaExceededError");
    });
    const captured = captureLoginGeneration();
    expect(captured).toBeNull();
    expect(reported).toHaveBeenCalledTimes(1);
    expect(readLoginGeneration()).toBeNull();
    expect(isSameLoginGeneration(captured)).toBe(false);
  });

  it("#151 重大1: 保存先の参照を拒まれる端末では、控えた値といまの値が同じになり、同じログインと見なす（タブが共有する下書きも無い）", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("[UNIT_TEST]拒否", "SecurityError");
    });
    const captured = captureLoginGeneration();
    expect(captured).not.toBeNull();
    expect(isSameLoginGeneration(captured)).toBe(true);
  });

  it("#151 重大1: 控えた後に保存先の参照を拒まれるようになっても、同じログインと見なす（下書きの消去は、保存先を開けない扱いになる）", () => {
    const captured = captureLoginGeneration();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("[UNIT_TEST]拒否", "SecurityError");
    });
    expect(isSameLoginGeneration(captured)).toBe(true);
  });
});
