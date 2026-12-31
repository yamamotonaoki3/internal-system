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
import {
  openDraftStorage,
  setBeforeDraftWrite,
  writeDraft,
} from "../drafts/draft-storage";
import { useLogin } from "./hooks/useLogin";
import {
  captureLoginGeneration,
  matchLoginGeneration,
  readLoginGeneration,
  renewLoginGeneration,
  renewLoginGenerationIfPending,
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
// 質問48（利用者の回答 A。2026-12-17）：照合の答えは3つ。same（同じログイン）・changed（別のログインと見分けた。いまのログインで確かめ直す）・
// unknown（見分けられない。下書きを消さず、残っている可能性を知らせる）。合図・記録が無いことだけで同じと見なさない。
const GENERATION_KEY = "internal-system:login-generation:v1";

function refuseStorageRead() {
  return vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("[UNIT_TEST]拒否", "SecurityError");
  });
}

describe("#151 レビュー5回目 重大1 世代の控えと照合", () => {
  it("#151 重大1: 記録が無ければ、控えるときに新しい世代を書き、その値を控える。記録があれば書き換えない", () => {
    const captured = captureLoginGeneration();
    expect(captured).toMatch(/^[0-9a-f]{32}$/);
    expect(localStorage.getItem(GENERATION_KEY)).toBe(captured);
    expect(captureLoginGeneration()).toBe(captured);
    expect(matchLoginGeneration(captured)).toBe("same");
  });

  it("#151 重大1: 控えた後に、別のタブがログインし直した・世代を消した後の書き込みに失敗したら、別のログインと見分ける（changed）", () => {
    const captured = captureLoginGeneration();
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-other-tab");
    expect(matchLoginGeneration(captured)).toBe("changed");
    localStorage.removeItem(GENERATION_KEY);
    expect(matchLoginGeneration(captured)).toBe("changed");
  });

  it("#151 重大1・質問48: 控えるときに世代を書けなければ null を控え、失敗を報告する。null は、記録なしのままでも同じと見なさず、見分けられない（unknown）", () => {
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
    expect(matchLoginGeneration(captured)).toBe("unknown");
    // 後から別のタブが世代を書いても、控えが無いので見分けられないまま
    vi.restoreAllMocks();
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-other-tab");
    expect(matchLoginGeneration(captured)).toBe("unknown");
  });

  it("#151 静的レビュー 重大2: 控えた時もいまも保存先の参照を拒まれても、同じログインと見なさない（見分けられない）。読めないことは同じログインの証拠にならない", () => {
    refuseStorageRead();
    const captured = captureLoginGeneration();
    expect(captured).not.toBeNull();
    expect(matchLoginGeneration(captured)).toBe("unknown");
  });

  it("#151 静的レビュー 重大2: 控えた時と照合の時の両方で、世代の読み出しだけが一時的に拒まれ、その後に回復しても、拒まれた照合は見分けられない", () => {
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const first = refuseStorageRead();
    const captured = captureLoginGeneration();
    first.mockRestore();
    // 別のタブで再ログインした
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    const second = refuseStorageRead();
    expect(matchLoginGeneration(captured)).toBe("unknown");
    second.mockRestore();
    expect(matchLoginGeneration(captured)).toBe("unknown");
  });

  it.each([
    ["別のタブで再ログインあり", true, "changed"],
    ["再ログインなし", false, "same"],
  ] as const)(
    "#151 質問48（%s）: 控えた後、照合の時だけ保存先を読めないと、見分けられない（unknown）。すぐ回復した後の照合は、また見分ける",
    (_name, relogin, afterRecovery) => {
      localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const captured = captureLoginGeneration();
      if (relogin)
        localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      const refused = refuseStorageRead();
      expect(matchLoginGeneration(captured)).toBe("unknown");
      refused.mockRestore();
      expect(matchLoginGeneration(captured)).toBe(afterRecovery);
    },
  );

  it("#151 質問48: 控えた時は保存先を読めず、照合の時に読めるようになっていたら、見分けられない（unknown）", () => {
    const refused = refuseStorageRead();
    const captured = captureLoginGeneration();
    refused.mockRestore();
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    expect(matchLoginGeneration(captured)).toBe("unknown");
  });
});

// #151 静的レビュー 重大2（後半）：再ログインで、前の世代を消す操作（removeItem）だけが一時的に拒まれると、前の世代が残り、
// 前のセッションで始めた確かめが同じログインに見える。そのログインのタブは、下書きを書く前に世代を書き換え直す
// （新しいセッションの下書きは、新しい世代の後にしか書かれない、を保つ）。下書きの書き込みの前の確かめは、起動時に main.tsx が登録する。
describe("#151 静的レビュー 重大2 前の世代を消せなかったログイン", () => {
  function refuseNextRemove() {
    const removeItem = Storage.prototype.removeItem;
    let refused = false;
    return vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (key === GENERATION_KEY && !refused) {
          refused = true;
          throw new DOMException("[UNIT_TEST]拒否", "SecurityError");
        }
        removeItem.call(this, key);
      });
  }

  it("#151 重大2: 消せなかった後、下書きを書く前の確かめで世代を書き換え直し、前のセッションの控えは別のログインと見分ける", () => {
    vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const captured = captureLoginGeneration();
    refuseNextRemove();
    renewLoginGeneration();
    // 前の世代が残っている（ここまでは見分けられない）
    expect(matchLoginGeneration(captured)).toBe("same");
    setBeforeDraftWrite(renewLoginGenerationIfPending);
    const storage = openDraftStorage();
    expect(storage).not.toBeNull();
    if (storage === null) return;
    writeDraft(
      storage,
      TEST_USER.id,
      "room:01JTESTROOM151000000000LG1",
      "[UNIT_TEST]新しいセッションの下書き",
      Date.now(),
    );
    expect(matchLoginGeneration(captured)).toBe("changed");
    setBeforeDraftWrite(null);
  });

  it("#151 重大2 対照: 前の世代を消せたログインでは、下書きを書く前の確かめは世代を変えない", () => {
    localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    renewLoginGeneration();
    const renewed = readLoginGeneration();
    renewLoginGenerationIfPending();
    expect(readLoginGeneration()).toBe(renewed);
  });
});
