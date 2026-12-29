// #551（151-b）画面の入口（main.tsx）が、起動のときに「下書きを書く前の、ログインの世代の書き換え直し」を登録すること。
// 期待値は login-generation.ts の説明（#151）から決める：このタブのログインで前の世代を消せなかったときは、
// 新しいセッションの下書きを書く前に世代を書き換え直す。書き換えないと、ほかのタブが前のセッションで控えた世代と同じままになり、
// 前のセッションの操作（下書きの消去など）を、新しいセッションの下書きにまで及ぼしうる。
// main.tsx は読み込むとすぐ描画するため、main.test.tsx と同じく、テストごとに #root を用意し、vi.resetModules で読み込み直す。
// 画面の中身（App）と、ほかのタブの合図の中継は軽い代わりにする。データは架空（[UNIT_TEST]）。
// main.tsx が作る本物の React の root・ルーターと、登録した復元の守り・読み取りの方針は、テストの後に外す（次のテストへ持ち越さない）。
import { act, screen } from "@testing-library/react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => ({
  root: undefined as Root | undefined,
  routers: [] as { dispose(): void }[],
  uninstalls: [] as (() => void)[],
}));

vi.mock("./App", () => ({ App: () => <p>[UNIT_TEST]551アプリの代わり</p> }));
vi.mock("./features/cases", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  installCaseAccessLossRelay: vi.fn(() => () => undefined),
}));
vi.mock("react-dom/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom/client")>();
  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      const root = actual.createRoot(...args);
      captured.root = root;
      return root;
    },
  };
});
vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    createBrowserRouter: (
      ...args: Parameters<typeof actual.createBrowserRouter>
    ) => {
      const router = actual.createBrowserRouter(...args);
      captured.routers.push(router);
      return router;
    },
  };
});
// 登録は本物のまま行い、返る解除の関数を控える（読み取りの方針は、守りより先に解除する）
vi.mock("./features/access-loss", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./features/access-loss")>();
  return {
    ...actual,
    installPageRestoreGuard: (
      ...args: Parameters<typeof actual.installPageRestoreGuard>
    ) => {
      const uninstall = actual.installPageRestoreGuard(...args);
      captured.uninstalls.push(uninstall);
      return uninstall;
    },
    installPageRestoreReadPolicy: (
      ...args: Parameters<typeof actual.installPageRestoreReadPolicy>
    ) => {
      const uninstall = actual.installPageRestoreReadPolicy(...args);
      captured.uninstalls.unshift(uninstall);
      return uninstall;
    },
  };
});

const GENERATION_KEY = "internal-system:login-generation:v1";
const OLD_GENERATION = "0123456789abcdef0123456789abcdef";
const USER_ID = "01JTESTMEMBER5510000000A01";
const ROOM_SCOPE = "room:01JTESTRM55100000000000001";
const DRAFT_BODY = "[UNIT_TEST]551新しいセッションの下書き";

let reportError: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);
  reportError = vi.fn();
  vi.stubGlobal("reportError", reportError);
});
afterEach(() => {
  try {
    act(() => captured.root?.unmount());
    for (const router of captured.routers) router.dispose();
    for (const uninstall of captured.uninstalls) uninstall();
  } finally {
    captured.root = undefined;
    captured.routers = [];
    captured.uninstalls = [];
    document.getElementById("root")?.remove();
    window.localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

/** main.tsx を読み込み、同じモジュールの組の世代と下書きの保存先を返す */
async function startApp() {
  vi.resetModules();
  await act(async () => {
    await import("./main");
  });
  expect(await screen.findByText("[UNIT_TEST]551アプリの代わり")).toBeTruthy();
  return {
    generation: await import("./features/auth/login-generation"),
    drafts: await import("./features/drafts/draft-storage"),
  };
}

/** 次の1回だけ、世代の削除を拒む（このタブのログインで前の世代を消せなかった状態を作る） */
function refuseNextGenerationRemove() {
  const removeItem = Storage.prototype.removeItem;
  let refused = false;
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
    this: Storage,
    key: string,
  ) {
    if (key === GENERATION_KEY && !refused) {
      refused = true;
      throw new DOMException("[UNIT_TEST]551拒否", "SecurityError");
    }
    removeItem.call(this, key);
  });
}

describe("#551 起動のときに、下書きを書く前の世代の書き換え直しを登録する", () => {
  it("#551: 前の世代を消せなかったログインの後、最初の下書きを書く前に世代を書き換え直し、下書きを書いた時点で世代は新しく、前のセッションの控えは別のログインと分かる", async () => {
    window.localStorage.setItem(GENERATION_KEY, OLD_GENERATION);
    const { generation, drafts } = await startApp();
    refuseNextGenerationRemove();
    generation.renewLoginGeneration();
    // 消せなかったことは標準の報告に渡り、前の世代はまだ残っている
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(GENERATION_KEY)).toBe(OLD_GENERATION);

    const storage = drafts.openDraftStorage();
    if (storage === null) throw new Error("保存先を開けません");
    // 下書きを保存先に書いた、その時点の世代を控える（書いた後に書き換えたのでは、書く前を守れない）
    const getItem = Storage.prototype.getItem;
    const setItem = Storage.prototype.setItem;
    const atDraftWrite: (string | null)[] = [];
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key !== GENERATION_KEY && value.includes(DRAFT_BODY))
        atDraftWrite.push(getItem.call(window.localStorage, GENERATION_KEY));
      setItem.call(this, key, value);
    });
    const now = Date.now();
    drafts.writeDraft(storage, USER_ID, ROOM_SCOPE, DRAFT_BODY, now);

    const renewed = window.localStorage.getItem(GENERATION_KEY);
    expect(renewed).toMatch(/^[0-9a-f]{32}$/);
    expect(renewed).not.toBe(OLD_GENERATION);
    expect(generation.matchLoginGeneration(OLD_GENERATION)).toBe("changed");
    // 下書きを書いた時点で、世代はもう書き換え直してあった
    expect(atDraftWrite).toStrictEqual([renewed]);
    // 下書きそのものは書かれている
    expect(drafts.readDraft(storage, USER_ID, ROOM_SCOPE, now)).toBe(
      DRAFT_BODY,
    );
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
