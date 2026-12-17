// #391 AC-7（計画 plan391b の 4 節「読み込み直しが waiting・reloading なら、守りの完了を待たず、元の失敗で返す」、8-3 節）：
// 本物の読み込み直しの入口（reload-after-access-loss）と、方針をつなぐ。実際の文書の遷移（browser-location）だけを差し替えて数える。
//   - 書き込みの成功の後、onSuccess が invalidateQueries を待つ。その取り直しの GET が、覆いの間の通信の失敗として待たされる
//   - 資格の喪失・利用者の切り替えの読み込み直しを始めると、waiting の知らせで、待たせた GET が元の失敗で終わり、書き込みの後処理が終わる
//   - 5秒の上限まで時計を進めなくても、既存の「1つ後のタスク」の遷移へ進む。別に進行中の本当の書き込みがあれば、その完了は待ち続ける
// 入口は文書ごとの状態を持ち、idle に戻れないので、各テストで vi.resetModules して、新しい文書として読み込む（守り・方針・api-client も同じ文書のもの）。
// 時刻は偽の時計で進める。通信は、要求の設定のアダプターで返す（本物の通信をしない。偽の時計の影響を受けない）。
// 期待の値（5秒）は、本番の定義から取り込まず、ここにリテラルで書く。データはすべて架空（testuser_391_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：test/read-policy-harness.ts の冒頭と同じ（このファイルでは、新しい文書の index から直接呼ぶ）
import {
  MutationObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";
import { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.unmock("./reload-after-access-loss");
vi.mock("./browser-location", () => ({
  reloadPage: vi.fn(),
  replacePage: vi.fn(),
}));

/** 持ち主のログアウト以外の、進行中の操作を待つ上限（#338）。これより手前で遷移することを確かめる */
const LIMIT_MS = 5_000;
const OWNER = {
  id: "01JTESTUSER391000000000RL1",
  displayName: "testuser_391_reload",
  loginId: "testuser_391_reload",
};
const ITEMS_KEY = ["test-391", "items"] as const;

async function freshDocument() {
  vi.resetModules();
  const accessLoss = await import("./index");
  const entry = await import("./reload-after-access-loss");
  const guard = await import("./page-restore-guard");
  const location = await import("./browser-location");
  const leaveGuard = await import("../leave-guard");
  const api = await import("../../services/api-client");
  return { accessLoss, entry, guard, location, leaveGuard, api };
}

type Doc = Awaited<ReturnType<typeof freshDocument>>;

function ok(config: InternalAxiosRequestConfig, data: unknown) {
  return { data, status: 200, statusText: "OK", headers: {}, config };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  // 方針を先に、守りを後に（計画 8-5）
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

/**
 * 新しい文書：持ち主のセッション、一覧の Query（観察者つき。1回目の取得は成功、2回目からは通信の失敗）、
 * 本物の守りで覆い（prepared）、方針を登録する（main.tsx と同じく、守りの後）
 */
async function arrange() {
  const m = await freshDocument();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(["auth", "session"], {
    user: OWNER,
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: null,
  });
  let itemCalls = 0;
  // 3回目（送り直し）が届いたら、答えずに止める（遅い・時間切れになる送り直しの代わり）。後始末で通信の失敗として終わらせる
  const stalled: (() => void)[] = [];
  const itemsAdapter = async (config: InternalAxiosRequestConfig) => {
    itemCalls += 1;
    if (itemCalls === 1) return ok(config, { items: ["[UNIT_TEST]391一覧"] });
    if (itemCalls >= 3)
      await new Promise<void>((resolve) => {
        stalled.push(resolve);
      });
    throw new AxiosError("Network Error", AxiosError.ERR_NETWORK, config);
  };
  const queryFn = () =>
    m.api.apiClient
      .get("/test-391/items", { adapter: itemsAdapter })
      .then((response) => response.data);
  await client.prefetchQuery({ queryKey: ITEMS_KEY, queryFn });
  const observer = new QueryObserver(client, {
    queryKey: ITEMS_KEY,
    queryFn,
    staleTime: Infinity,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  const stopGuard = m.accessLoss.installPageRestoreGuard({
    queryClient: client,
    verifySession: () => Promise.resolve("unknown"),
    onOtherUser: () => undefined,
    listTargets: () => [
      { caseId: "01JTESTCASE391000000000RL01", roomId: null },
    ],
    contextOf: (userId, target) => ({
      userId,
      caseId: target.caseId,
      roomId: target.roomId,
      generation: 0,
      period: 0,
      login: null,
      since: 0,
    }),
    verifyCase: () =>
      Promise.resolve({ verdict: "unverified", failureStatus: 0 }),
    settleCase: () => "unverified",
  });
  const stopPolicy = m.accessLoss.installPageRestoreReadPolicy({
    isImmediateRequest: () => false,
  });
  cleanups.push(() => {
    stopPolicy();
    stopGuard();
    for (const release of stalled.splice(0)) release();
    unsubscribe();
    m.leaveGuard.restoreBeforeUnload();
    client.clear();
  });
  window.dispatchEvent(
    new PageTransitionEvent("pagehide", { persisted: true }),
  );
  expect(m.guard.getPageRestoreState()).toBe("prepared");
  return { m, client, itemCalls: () => itemCalls, stopGuard };
}

/** 成功した書き込みの後に、onSuccess で一覧の取り直しを待つ（useManageChannel.ts と同じ形） */
function startWriteThatRefetches(m: Doc, client: QueryClient) {
  const observer = new MutationObserver(client, {
    mutationFn: () =>
      m.api.apiClient.post(
        "/test-391/write",
        { value: "[UNIT_TEST]391" },
        { adapter: async (config) => ok(config, { saved: true }) },
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: ITEMS_KEY }),
  });
  return observer.mutate();
}

/** 後から1往復を送り、その応答まで待つ（先の失敗の続きの処理が、方針まで届いたことを確かめる。偽の時計を進めない） */
async function afterLaterRoundTrip(m: Doc) {
  await m.api.apiClient.get("/test-391/later", {
    adapter: async (config) => ok(config, {}),
  });
}

/** 取り直しの GET が待たされ、書き込みの後処理が終わっていないところまで進める */
async function untilRefetchHeld(
  m: Doc,
  client: QueryClient,
  itemCalls: () => number,
) {
  const settled = startWriteThatRefetches(m, client);
  await vi.waitUntil(() => itemCalls() === 2, { interval: 1 });
  await afterLaterRoundTrip(m);
  expect(client.getMutationCache().getAll()[0]?.state.status).toBe("pending");
  expect(client.getQueryState(ITEMS_KEY)?.fetchStatus).toBe("fetching");
  // 約束をそのまま返すと、呼び出し元の await が書き込みの完了まで待ち、読み込み直しを始める前に止まるので、包んで返す
  return { settled };
}

describe("#391 AC-7 計画 8-3 読み込み直しが始まったら、待たせた GET を元の失敗で終わらせ、5秒の上限まで待たせない", () => {
  it.each([
    [
      "資格の喪失（requestAccessLossReload）",
      (m: Doc, client: QueryClient) =>
        void m.entry.requestAccessLossReload(client, {
          ownerId: OWNER.id,
          reason: "lost",
        }),
    ],
    [
      "利用者の切り替え（requestUserSwitchReload）",
      (m: Doc, client: QueryClient) => m.entry.requestUserSwitchReload(client),
    ],
  ])(
    "#391 AC-7: 書き込みの後の取り直しが待たされている間に%sの読み込み直しを始めると、取り直しは元の失敗（状態 0）で終わり、書き込みの後処理が終わって、5秒より前に読み込み直す",
    async (_label, start) => {
      const { m, client, itemCalls } = await arrange();
      const { settled } = await untilRefetchHeld(m, client, itemCalls);
      start(m, client);
      expect(m.entry.getAccessLossReloadState()).toBe("waiting");
      await settled;
      expect(client.getMutationCache().getAll()[0]?.state.status).toBe(
        "success",
      );
      expect(client.getQueryState(ITEMS_KEY)?.error).toMatchObject({
        status: 0,
        code: "NETWORK_ERROR",
      });
      await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
      expect(m.location.reloadPage).toHaveBeenCalledTimes(1);
      // 待たせた GET は送り直さない（守りは prepared のまま。守りの完了を待たない）
      expect(itemCalls()).toBe(2);
      expect(m.guard.getPageRestoreState()).toBe("prepared");
    },
  );

  it("#391 AC-7: 別に進行中の本当の書き込みがあれば、待たせた GET が終わった後も、その完了を待ってから読み込み直す", async () => {
    const { m, client, itemCalls } = await arrange();
    const write = deferred();
    const pendingWrite = m.api.apiClient.post(
      "/test-391/other-write",
      { value: "[UNIT_TEST]391進行中" },
      {
        adapter: async (config) => {
          await write.promise;
          return ok(config, { saved: true });
        },
      },
    );
    await vi.waitUntil(() => m.api.getPendingWriteCount() === 1, {
      interval: 1,
    });
    const { settled } = await untilRefetchHeld(m, client, itemCalls);
    void m.entry.requestAccessLossReload(client, {
      ownerId: OWNER.id,
      reason: "lost",
    });
    await settled;
    expect(client.getMutationCache().getAll()[0]?.state.status).toBe("success");
    await vi.advanceTimersByTimeAsync(LIMIT_MS / 2);
    expect(m.location.reloadPage).not.toHaveBeenCalled();
    write.resolve();
    await pendingWrite;
    await vi.advanceTimersByTimeAsync(1);
    expect(m.location.reloadPage).toHaveBeenCalledTimes(1);
    expect(itemCalls()).toBe(2);
  });
});

// #391 コードレビュー1回目の重大1（AC-7）：覆いが外れて（守りだけの解除で idle）送り直すと決まった後、実際に送る前に、読み込み直しが始まった場合。
// 「決まった後・送る前」の隙間は、apiClient の公開の口（要求のインターセプター。本番のインターセプター・アダプターより先に動く）で作る。
// 送り直しが送られてしまうと、遅い（ここでは答えない）送り直しを書き込みの後処理が待ち、読み込み直しが5秒の上限まで待たされる。
// 送っていないことは、アダプター（サーバーの代わり）が受けた回数で確かめる。
describe("#391 AC-7 重大1 送り直しが決まった後・送る前に読み込み直しが始まったら、送らずに元の失敗で終わらせ、5秒の上限まで待たせない", () => {
  it.each([
    [
      "資格の喪失（requestAccessLossReload）",
      (m: Doc, client: QueryClient) =>
        void m.entry.requestAccessLossReload(client, {
          ownerId: OWNER.id,
          reason: "lost",
        }),
    ],
    [
      "利用者の切り替え（requestUserSwitchReload）",
      (m: Doc, client: QueryClient) => m.entry.requestUserSwitchReload(client),
    ],
  ])(
    "#391 AC-7 重大1: 送り直しの要求がインターセプターを通るときに%sの読み込み直しを始めると、送り直しは送られず（一覧の取得は2回のまま）、取り直しは元の失敗で終わり、5秒より前に読み込み直す",
    async (_label, start) => {
      const { m, client, itemCalls, stopGuard } = await arrange();
      const { settled } = await untilRefetchHeld(m, client, itemCalls);
      let armed = true;
      const id = m.api.apiClient.interceptors.request.use((config) => {
        if (armed && config.url === "/test-391/items") {
          armed = false;
          start(m, client);
        }
        return config;
      });
      cleanups.unshift(() => m.api.apiClient.interceptors.request.eject(id));
      // 守りだけを解除する（idle の知らせ）：待たせた GET を送り直すと決まる
      stopGuard();
      await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
      expect(armed).toBe(false);
      expect(m.entry.getAccessLossReloadState()).not.toBe("idle");
      expect(m.location.reloadPage).toHaveBeenCalledTimes(1);
      expect(itemCalls()).toBe(2);
      expect(client.getMutationCache().getAll()[0]?.state.status).toBe(
        "success",
      );
      expect(client.getQueryState(ITEMS_KEY)?.error).toMatchObject({
        status: 0,
        code: "NETWORK_ERROR",
      });
      await settled;
    },
  );
});

// #391 コードレビュー3回目の重大（利用者の決定：送った後でも取りやめられる形にする。AC-7）：送り直しが、アダプターに渡った後（サーバーの代わりのアダプターが
// 受けて、答えずに止まっている間）に、読み込み直しが始まった場合。送る前の確かめの後に残る非同期の隙間（xhr の Cookie の読み取りなど）が、どこにあっても、
// 送った後で取りやめて元の失敗で決着できれば、書き込みの後処理は遅い送り直しを待たず、読み込み直しは5秒の上限まで待たされない。
// 止めたアダプターは、中断の信号を受けても答えない（外側の決着が、アダプターの決着に頼らないことを確かめる）。
describe("#391 AC-7 重大（3回目）送り直しがアダプターの中で止まっている間に読み込み直しが始まっても、5秒の上限まで待たせない", () => {
  it.each([
    [
      "資格の喪失（requestAccessLossReload）",
      (m: Doc, client: QueryClient) =>
        void m.entry.requestAccessLossReload(client, {
          ownerId: OWNER.id,
          reason: "lost",
        }),
    ],
    [
      "利用者の切り替え（requestUserSwitchReload）",
      (m: Doc, client: QueryClient) => m.entry.requestUserSwitchReload(client),
    ],
  ])(
    "#391 AC-7 重大（3回目）: 送り直しがアダプターの中で答えずに止まっている間に%sの読み込み直しを始めると、取り直しは元の失敗（状態 0）で終わり、書き込みの後処理が終わって、5秒より前に読み込み直す",
    async (_label, start) => {
      const { m, client, itemCalls, stopGuard } = await arrange();
      const { settled } = await untilRefetchHeld(m, client, itemCalls);
      // 守りだけを解除する（idle の知らせ）：待たせた GET を送り直し、送り直しはアダプターの中で止まる
      stopGuard();
      await vi.waitUntil(() => itemCalls() === 3, { interval: 1 });
      start(m, client);
      await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
      expect(m.location.reloadPage).toHaveBeenCalledTimes(1);
      expect(client.getMutationCache().getAll()[0]?.state.status).toBe(
        "success",
      );
      expect(client.getQueryState(ITEMS_KEY)?.error).toMatchObject({
        status: 0,
        code: "NETWORK_ERROR",
      });
      expect(itemCalls()).toBe(3);
      await settled;
    },
  );
});
