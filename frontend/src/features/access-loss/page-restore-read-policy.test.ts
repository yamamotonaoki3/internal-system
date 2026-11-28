// #391 AC-1〜AC-5・AC-7・AC-8（計画 plan391b の 4 節の状態の表・5-3 節、8-1 の「保留対象」「対象外」「再送成功・再失敗」「取り消し」「保留終了」
// 「守りだけの解除」「再登録」「authの判定」）：読み取りの失敗の方針（installPageRestoreReadPolicy）と、本物の api-client をつなぐ。
// 方針は、復元の状態（page-restore-guard）と読み込み直しの状態（reload-after-access-loss）を購読し、
//   復元が prepared・verifying・failed で、読み込み直しが idle の間だけ、GET の通信の失敗・時間切れ・5xx を待たせる。
//   復元が idle に戻ったら（確かめの成功・守りだけの解除のどちらでも）、待たせた GET を新しく1回送り、その実際の結果を返す。
//   handedOff・読み込み直しの waiting・reloading・方針自身の解除・差し替えでは、元の失敗で返す。信号の中断では、送り直さずに失敗で返す。
// 2つの状態は、このファイルで、手で切り替えられる差し替えにする（本物の守りは idle から prepared へしか直接に動かせず、読み込み直しは idle に戻れないため）。
// 本物の守り・本物の読み込み直しとの接続は、page-restore-read-policy.teardown.test.ts・page-restore-read-policy.reload.test.ts と画面のテストで確かめる。
// 待たせたものは、必ず本当の結果で決着させ（テストの終わりに待ちを残さない）、処理の終わりは外から分かる条件で待つ。
// 期待の値は、本番の定義から取り込まず、ここにリテラルで書く。データはすべて架空（testuser_391_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：test/read-policy-harness.ts の冒頭。方針は、復元の状態を getPageRestoreState・subscribePageRestoreState で、
//   読み込み直しの状態を getAccessLossReloadState・subscribeAccessLossReloadState で読む（どちらも access-loss の既存の口）。
import { QueryClient } from "@tanstack/react-query";
import { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../../services/api-client";
import {
  afterLaterReadRoundTrip,
  disposeReadPolicyWorld,
  installReadPolicyLikeMain,
  trackSettled,
} from "../../test/read-policy-harness";
import { server } from "../../test/server";
import { fetchSession } from "../auth/api/auth-api";
import {
  confirmSessionUserAfterMismatch,
  createSessionUserMismatchHandler,
} from "../auth/session-user-mismatch-handler";

const stores = vi.hoisted(() => {
  function store<T extends string>(initial: T) {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set(next: T) {
        value = next;
        listeners.forEach((listener) => listener());
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      listeners: () => listeners.size,
    };
  }
  return {
    restore: store<"idle" | "prepared" | "verifying" | "failed" | "handedOff">(
      "idle",
    ),
    reload: store<"idle" | "waiting" | "reloading">("idle"),
  };
});

vi.mock("./page-restore-guard", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPageRestoreState: stores.restore.get,
  subscribePageRestoreState: stores.restore.subscribe,
}));
vi.mock("./reload-after-access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestAccessLossReload: vi.fn(() => Promise.resolve()),
  requestUserSwitchReload: vi.fn(),
  getAccessLossReloadState: stores.reload.get,
  subscribeAccessLossReloadState: stores.reload.subscribe,
}));

const PATH = "/test-391/policy-read";
const SESSION_USER = {
  id: "01JTESTUSER391000000000PL1",
  displayName: "testuser_391_policy",
  loginId: "testuser_391_policy",
};

type Answer =
  | { kind: "ok"; value?: string }
  | { kind: "network" }
  | { kind: "status"; status: number; code?: string };

const stopListening: (() => void)[] = [];

/**
 * 架空の API。answers を先頭から使い、空なら成功。gates は、要求が届いた順に使う保留。
 * calls は受けた要求の数、answered は応答が画面の側へ届いた数（request:end）
 */
function respondRead(answers: Answer[], method: "get" | "post" = "get") {
  const state = { calls: 0, answered: 0, gates: [] as Promise<void>[] };
  const onEnd = ({ request }: { request: Request }) => {
    if (new URL(request.url).pathname === `/api${PATH}`) state.answered += 1;
  };
  server.events.on("request:end", onEnd);
  stopListening.push(() => server.events.removeListener("request:end", onEnd));
  server.use(
    http[method](`/api${PATH}`, async () => {
      state.calls += 1;
      const answer = answers.shift() ?? { kind: "ok" };
      const waiting = state.gates.shift();
      if (waiting !== undefined) await waiting;
      if (answer.kind === "network") return HttpResponse.error();
      if (answer.kind === "status")
        return HttpResponse.json(
          answer.code === undefined
            ? { message: "[UNIT_TEST]391コードなし" }
            : { code: answer.code, message: "[UNIT_TEST]391失敗" },
          { status: answer.status },
        );
      return HttpResponse.json({
        value: answer.value ?? `[UNIT_TEST]391応答${state.calls}`,
      });
    }),
  );
  return state;
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** GET を送り、その失敗の応答が届き、続きの処理が終わった（後からの1往復が終わった）ところで、まだ決着していないことを確かめる */
async function heldRead(
  read: { answered: number },
  options: { signal?: AbortSignal } = {},
) {
  const before = read.answered;
  const request = trackSettled(apiClient.get(PATH, options));
  await vi.waitFor(() => expect(read.answered).toBe(before + 1));
  await afterLaterReadRoundTrip();
  expect(request.current()).toEqual({ state: "pending" });
  return request;
}

let baseline: { restore: number; reload: number };

beforeEach(() => {
  stores.restore.set("idle");
  stores.reload.set("idle");
  baseline = {
    restore: stores.restore.listeners(),
    reload: stores.reload.listeners(),
  };
});
afterEach(() => {
  // 方針を先に解除し（read-policy-harness）、その後に状態を戻す（守りの解除に当たる）。順を逆にすると、待ちの送り直しが起きる
  disposeReadPolicyWorld();
  stores.restore.set("idle");
  stores.reload.set("idle");
  for (const stop of stopListening.splice(0)) stop();
});

describe("#391 AC-1・AC-2 計画 8-1 保留対象：覆いの3つの状態で、GET の通信の失敗・時間切れ・5xx を待たせる", () => {
  it.each([
    ["prepared", "通信の失敗", { kind: "network" }],
    ["verifying", "通信の失敗", { kind: "network" }],
    ["failed", "通信の失敗", { kind: "network" }],
    [
      "prepared",
      "500",
      { kind: "status", status: 500, code: "INTERNAL_ERROR" },
    ],
    [
      "verifying",
      "503",
      { kind: "status", status: 503, code: "SERVICE_UNAVAILABLE" },
    ],
    ["failed", "599", { kind: "status", status: 599 }],
  ] as ["prepared" | "verifying" | "failed", string, Answer][])(
    "#391 AC-1・AC-2: 復元が %s・読み込み直しが idle の間、GET の%sは決着せず、復元が idle に戻ったら新しく1回送り、その結果（成功）を返す",
    async (state, _label, answer) => {
      const read = respondRead([
        answer,
        { kind: "ok", value: "[UNIT_TEST]391送り直しの結果" },
      ]);
      installReadPolicyLikeMain({ isImmediateRequest: () => false });
      stores.restore.set(state);
      const request = await heldRead(read);
      stores.restore.set("idle");
      expect(await request.done).toMatchObject({
        state: "resolved",
        value: { data: { value: "[UNIT_TEST]391送り直しの結果" } },
      });
      expect(read.calls).toBe(2);
    },
  );

  it.each(["ECONNABORTED", "ETIMEDOUT"])(
    "#391 AC-1・AC-2: 覆いの間、GET の時間切れ（%s）も待たせ、idle に戻ったら送り直す",
    async (code) => {
      installReadPolicyLikeMain({ isImmediateRequest: () => false });
      stores.restore.set("verifying");
      let calls = 0;
      const adapter = async (config: InternalAxiosRequestConfig) => {
        calls += 1;
        if (calls === 1)
          throw new AxiosError("[UNIT_TEST]391時間切れ", code, config);
        return {
          data: { value: "[UNIT_TEST]391送り直し" },
          status: 200,
          statusText: "OK",
          headers: {},
          config,
        };
      };
      const request = trackSettled(apiClient.get(PATH, { adapter }));
      await vi.waitFor(() => expect(calls).toBe(1));
      await afterLaterReadRoundTrip();
      expect(request.current()).toEqual({ state: "pending" });
      stores.restore.set("idle");
      expect(await request.done).toMatchObject({
        state: "resolved",
        value: { data: { value: "[UNIT_TEST]391送り直し" } },
      });
      expect(calls).toBe(2);
    },
  );

  it("#391 AC-3: 待たせた GET が複数あれば、idle に戻ったときに、それぞれを1回ずつ送り直す（まとめての送り直しは既知の動き）", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "network" },
      { kind: "ok", value: "[UNIT_TEST]391a" },
      { kind: "ok", value: "[UNIT_TEST]391b" },
    ]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("prepared");
    const first = await heldRead(read);
    const second = await heldRead(read);
    stores.restore.set("idle");
    expect((await first.done).state).toBe("resolved");
    expect((await second.done).state).toBe("resolved");
    expect(read.calls).toBe(4);
  });
});

describe("#391 AC-3 計画 8-1 再送成功・再失敗", () => {
  it("#391 AC-3: idle に戻って送り直した GET も失敗したら、その失敗（新しい取得の結果）を返す。自動の再試行を足さない（要求は合わせて2回）", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "status", status: 503, code: "[UNIT_TEST]391送り直しの失敗" },
    ]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("failed");
    const request = await heldRead(read);
    stores.restore.set("idle");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 503, code: "[UNIT_TEST]391送り直しの失敗" },
    });
    await afterLaterReadRoundTrip();
    expect(read.calls).toBe(2);
  });

  it("#391 AC-3: idle に戻った直後、送る前に再び覆われたら、待ち続ける。次に idle に戻ったときに1回だけ送り直す", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "ok", value: "[UNIT_TEST]391後の送り直し" },
    ]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const request = await heldRead(read);
    stores.restore.set("idle");
    stores.restore.set("prepared");
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    expect(read.calls).toBe(1);
    stores.restore.set("idle");
    expect(await request.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391後の送り直し" } },
    });
    expect(read.calls).toBe(2);
  });

  it("#391 AC-7: idle に戻った直後、送る前に読み込み直しが始まったら、送り直さずに元の失敗で返す", async () => {
    const read = respondRead([
      { kind: "status", status: 503, code: "[UNIT_TEST]391元の失敗" },
    ]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const request = await heldRead(read);
    stores.restore.set("idle");
    stores.reload.set("waiting");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 503, code: "[UNIT_TEST]391元の失敗" },
    });
    await afterLaterReadRoundTrip();
    expect(read.calls).toBe(1);
  });
});

describe("#391 AC-4 計画 8-1 対象外：待たせない", () => {
  it("#391 AC-4: 方針を登録していなければ、覆いの間でも、GET の通信の失敗はすぐに返る（test/setup.ts では登録しない。今の main と同じ）", async () => {
    respondRead([{ kind: "network" }]);
    stores.restore.set("verifying");
    await expect(apiClient.get(PATH)).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
  });

  it.each([
    ["復元が idle・読み込み直しが idle", "idle", "idle"],
    ["復元が handedOff", "handedOff", "idle"],
    ["読み込み直しが waiting（復元は prepared）", "prepared", "waiting"],
    ["読み込み直しが reloading（復元は verifying）", "verifying", "reloading"],
  ] as const)(
    "#391 AC-4・AC-7: %sのときは、GET の通信の失敗を待たせず、状態 0・NETWORK_ERROR ですぐに返す",
    async (_label, restore, reload) => {
      const read = respondRead([{ kind: "network" }]);
      installReadPolicyLikeMain({ isImmediateRequest: () => false });
      stores.restore.set(restore);
      stores.reload.set(reload);
      await expect(apiClient.get(PATH)).rejects.toMatchObject({
        status: 0,
        code: "NETWORK_ERROR",
      });
      expect(read.calls).toBe(1);
    },
  );

  it.each([
    [401, "UNAUTHENTICATED"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "SESSION_USER_MISMATCH"],
    [429, "RATE_LIMITED"],
  ])(
    "#391 AC-4: 覆いの間でも、GET の %i（%s）は待たせずに返す",
    async (status, code) => {
      respondRead([{ kind: "status", status, code }]);
      installReadPolicyLikeMain({ isImmediateRequest: () => false });
      stores.restore.set("verifying");
      await expect(apiClient.get(PATH)).rejects.toMatchObject({
        status,
        code,
      });
    },
  );

  it("#391 AC-4: 覆いの間でも、GET 以外（POST）の通信の失敗は待たせない", async () => {
    respondRead([{ kind: "network" }], "post");
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    await expect(apiClient.post(PATH, { value: 1 })).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
  });

  it("#391 AC-4 軽微1: 方針が idle のとき、取り消された GET の失敗の形は、今までと同じ（状態 0・NETWORK_ERROR）", async () => {
    const read = respondRead([]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    const controller = new AbortController();
    controller.abort();
    await expect(
      apiClient.get(PATH, { signal: controller.signal }),
    ).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
      message: "通信できませんでした。接続を確かめてください",
    });
    expect(read.calls).toBe(0);
  });

  it("#391 AC-4: 覆いの間、初めから取り消された GET は待たせず、送らない", async () => {
    const read = respondRead([]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const controller = new AbortController();
    controller.abort();
    await expect(
      apiClient.get(PATH, { signal: controller.signal }),
    ).rejects.toMatchObject({ status: 0 });
    expect(read.calls).toBe(0);
  });

  it("#391 AC-4: 覆いの間、応答の検証の失敗（形の違う成功の応答）は、待たせずに、API の失敗でない例外のまま返る", async () => {
    server.use(
      http.get("/api/auth/session", () =>
        HttpResponse.json({ user: { id: 391 } }),
      ),
    );
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const outcome = await trackSettled(fetchSession()).done;
    expect(outcome.state).toBe("rejected");
    expect(outcome).not.toMatchObject({
      error: { status: expect.any(Number) },
    });
    // 応答の検証の失敗（Zod の検証の例外。項目ごとの問題を持つ）
    expect(outcome).toMatchObject({ error: { issues: expect.any(Array) } });
  });
});

describe("#391 AC-4・AC-7 計画 8-1 取り消し：待っている間に信号が中断されたら、送り直さない", () => {
  it("#391 AC-4: 待っている間に信号を中断したら、失敗（状態 0）で返し、その後に idle に戻っても送り直さない", async () => {
    const read = respondRead([{ kind: "network" }]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const controller = new AbortController();
    const request = await heldRead(read, { signal: controller.signal });
    controller.abort();
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 0 },
    });
    stores.restore.set("idle");
    await afterLaterReadRoundTrip();
    expect(read.calls).toBe(1);
  });
});

describe("#391 AC-7 計画 8-1 保留終了：引き渡し・読み込み直しの開始で、元の失敗で返す（守りの完了を待たない）", () => {
  it.each([
    [
      "復元が handedOff になった",
      "verifying",
      () => stores.restore.set("handedOff"),
    ],
    [
      "読み込み直しが waiting になった（復元は verifying のまま）",
      "verifying",
      () => stores.reload.set("waiting"),
    ],
    [
      "読み込み直しが reloading になった（復元は failed のまま）",
      "failed",
      () => stores.reload.set("reloading"),
    ],
  ] as const)(
    "#391 AC-7: 待っている間に%sら、送り直さず、元の失敗で返す",
    async (_label, covered, change) => {
      const read = respondRead([
        { kind: "status", status: 503, code: "[UNIT_TEST]391元の失敗" },
      ]);
      installReadPolicyLikeMain({ isImmediateRequest: () => false });
      stores.restore.set(covered);
      const request = await heldRead(read);
      change();
      expect(await request.done).toMatchObject({
        state: "rejected",
        error: { status: 503, code: "[UNIT_TEST]391元の失敗" },
      });
      await afterLaterReadRoundTrip();
      expect(read.calls).toBe(1);
    },
  );
});

describe("#391 AC-7・AC-8 計画 8-1 再登録・方針自身の解除", () => {
  it("#391 AC-7・AC-8: 待っている間に方針を解除したら、元の失敗で返す。購読を残さず、その後の覆いの間の失敗は待たせない。解除は繰り返し呼べる", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "status", status: 503, code: "[UNIT_TEST]391解除の後" },
    ]);
    const dispose = installReadPolicyLikeMain({
      isImmediateRequest: () => false,
    });
    stores.restore.set("verifying");
    const request = await heldRead(read);
    dispose();
    dispose();
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 0, code: "NETWORK_ERROR" },
    });
    expect(stores.restore.listeners()).toBe(baseline.restore);
    expect(stores.reload.listeners()).toBe(baseline.reload);
    await expect(apiClient.get(PATH)).rejects.toMatchObject({
      status: 503,
      code: "[UNIT_TEST]391解除の後",
    });
    stores.restore.set("idle");
    await afterLaterReadRoundTrip();
    expect(read.calls).toBe(2);
  });

  it("#391 AC-8: 登録し直したら、前の方針で待っていた要求は元の失敗で返し、購読は1組だけ。古い解除は新しい方針を外さない", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "network" },
      { kind: "ok", value: "[UNIT_TEST]391新しい方針の送り直し" },
    ]);
    const disposeOld = installReadPolicyLikeMain({
      isImmediateRequest: () => false,
    });
    stores.restore.set("prepared");
    const old = await heldRead(read);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    expect(await old.done).toMatchObject({
      state: "rejected",
      error: { status: 0 },
    });
    disposeOld();
    expect(stores.restore.listeners()).toBe(baseline.restore + 1);
    expect(stores.reload.listeners()).toBe(baseline.reload + 1);
    const next = await heldRead(read);
    stores.restore.set("idle");
    expect(await next.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391新しい方針の送り直し" } },
    });
    expect(read.calls).toBe(3);
  });
});

describe("#391 AC-5 計画 8-1 authの判定：待たせない要求は、失敗を受け取った時点で判定する", () => {
  it("#391 AC-5: 判定の関数には、要求の method と url（baseURL を除いた値）を渡し、真なら覆いの間でも待たせない", async () => {
    respondRead([{ kind: "network" }]);
    const isImmediateRequest = vi.fn<
      (request: { method: string; url: string }) => boolean
    >(() => true);
    installReadPolicyLikeMain({ isImmediateRequest });
    stores.restore.set("verifying");
    await expect(apiClient.get(PATH)).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
    const request = isImmediateRequest.mock.calls.at(-1)?.[0];
    expect(request?.method.toLowerCase()).toBe("get");
    expect(request?.url).toBe(PATH);
  });

  it("#391 AC-5: 送った時点では判定が偽でも、失敗を受け取った時点で真なら、待たせない", async () => {
    const read = respondRead([{ kind: "network" }]);
    let immediate = false;
    installReadPolicyLikeMain({ isImmediateRequest: () => immediate });
    stores.restore.set("verifying");
    const held = gate();
    read.gates.push(held.promise);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(read.calls).toBe(1));
    immediate = true;
    held.release();
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 0, code: "NETWORK_ERROR" },
    });
  });

  it("#391 AC-5: 送った時点では判定が真でも、失敗を受け取った時点で偽なら、待たせる（送った時の印では見分けない）", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "ok", value: "[UNIT_TEST]391判定の後" },
    ]);
    let immediate = true;
    installReadPolicyLikeMain({ isImmediateRequest: () => immediate });
    stores.restore.set("verifying");
    const held = gate();
    read.gates.push(held.promise);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(read.calls).toBe(1));
    immediate = false;
    held.release();
    await vi.waitFor(() => expect(read.answered).toBe(1));
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    stores.restore.set("idle");
    expect(await request.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391判定の後" } },
    });
  });

  describe("main.tsx と同じく、auth の判定の関数（isSessionUserConfirmationRequest）を渡す", () => {
    let client: QueryClient;

    beforeEach(() => {
      client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      client.setQueryDefaults(["auth", "session"], { queryFn: fetchSession });
      client.setQueryData(["auth", "session"], {
        user: SESSION_USER,
        permissions: [],
        mustChangePassword: false,
        reauthenticatedAt: null,
      });
      createSessionUserMismatchHandler({
        queryClient: client,
        onOtherUser: vi.fn(),
      });
    });
    afterEach(() => {
      client.clear();
    });

    it("#391 AC-5: 覆いの間に、409 の後のセッションの確かめの GET /api/auth/session が通信の失敗なら、待たせず、確かめは unknown で終わる", async () => {
      let calls = 0;
      server.use(
        http.get("/api/auth/session", () => {
          calls += 1;
          return HttpResponse.error();
        }),
      );
      installReadPolicyLikeMain();
      stores.restore.set("verifying");
      const outcome = trackSettled(confirmSessionUserAfterMismatch());
      await vi.waitFor(() => expect(calls).toBe(1));
      await afterLaterReadRoundTrip();
      expect(await outcome.done).toEqual({
        state: "resolved",
        value: "unknown",
      });
      expect(calls).toBe(1);
    });

    it("#391 AC-5（対照）: 覆いの間に、409 の後の確かめの外で、通常のセッションの GET が通信の失敗なら、待たせる（idle に戻ったら送り直す）", async () => {
      const answers: ("network" | "ok")[] = ["network", "ok"];
      server.use(
        http.get("/api/auth/session", () =>
          answers.shift() === "network"
            ? HttpResponse.error()
            : HttpResponse.json({
                user: SESSION_USER,
                permissions: [],
                mustChangePassword: false,
                reauthenticatedAt: null,
              }),
        ),
      );
      installReadPolicyLikeMain();
      stores.restore.set("verifying");
      const request = trackSettled(fetchSession());
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      await afterLaterReadRoundTrip();
      expect(request.current()).toEqual({ state: "pending" });
      stores.restore.set("idle");
      expect(await request.done).toMatchObject({
        state: "resolved",
        value: { user: { id: SESSION_USER.id } },
      });
    });
  });
});

// #391 コードレビュー1回目の重大1（AC-3・AC-7・AC-8）：送り直すと決まった後、実際に送る（サーバーに要求が届く）前に、状態が変わる場合。
// 「決まった後・送る前」の隙間は、本番の実装の中身に頼らず、apiClient の公開の口（要求のインターセプター）で作る：
// テストが足したインターセプターは、本番のインターセプター・アダプターより先に動く（axios は、後から足した要求のインターセプターを先に動かす）。
// 送り直しの要求が、このインターセプターを通るときに、状態を変える。送っていないことは、サーバー（MSW）が受けた要求の数で確かめる。
describe("#391 AC-3・AC-7・AC-8 重大1 送り直しが決まった後・送る前の状態の変化", () => {
  const ejects: (() => void)[] = [];
  afterEach(() => {
    for (const eject of ejects.splice(0)) eject();
  });

  /** 次に PATH の要求がインターセプターを通るとき（= 送り直し。元の要求は既に通った）に、1回だけ change を呼ぶ */
  function onResendAboutToSend(change: () => void) {
    let armed = true;
    const id = apiClient.interceptors.request.use((config) => {
      if (armed && config.url === PATH) {
        armed = false;
        change();
      }
      return config;
    });
    ejects.push(() => apiClient.interceptors.request.eject(id));
  }

  it.each([
    ["読み込み直しが waiting になった", () => stores.reload.set("waiting")],
    ["読み込み直しが reloading になった", () => stores.reload.set("reloading")],
    ["復元が handedOff になった", () => stores.restore.set("handedOff")],
  ])(
    "#391 AC-7 重大1: 送り直しが決まった後・送る前に%sら、送らずに（サーバーへの要求は1回のまま）、元の失敗で返す",
    async (_label, change) => {
      const read = respondRead([
        { kind: "status", status: 503, code: "[UNIT_TEST]391元の失敗" },
        { kind: "ok", value: "[UNIT_TEST]391送ってはいけない" },
      ]);
      installReadPolicyLikeMain({ isImmediateRequest: () => false });
      stores.restore.set("verifying");
      const request = await heldRead(read);
      onResendAboutToSend(change);
      stores.restore.set("idle");
      expect(await request.done).toMatchObject({
        state: "rejected",
        error: { status: 503, code: "[UNIT_TEST]391元の失敗" },
      });
      await afterLaterReadRoundTrip();
      expect(read.calls).toBe(1);
    },
  );

  it("#391 AC-3 重大1: 送り直しが決まった後・送る前に、再び覆われたら（prepared）、送らずに待ち続ける。覆いが外れたら、そのときに1回だけ送り、その結果を返す", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "ok", value: "[UNIT_TEST]391覆いが外れた後の送り直し" },
    ]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const request = await heldRead(read);
    onResendAboutToSend(() => stores.restore.set("prepared"));
    stores.restore.set("idle");
    // インターセプターを通った（状態を変えた）後の続きの終わりを、後からの1往復で待つ
    await vi.waitFor(() => expect(stores.restore.get()).toBe("prepared"));
    await afterLaterReadRoundTrip();
    expect(read.calls).toBe(1);
    expect(request.current()).toEqual({ state: "pending" });
    stores.restore.set("idle");
    expect(await request.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391覆いが外れた後の送り直し" } },
    });
    expect(read.calls).toBe(2);
  });

  it.each([
    ["方針が解除された", (dispose: () => void) => dispose()],
    [
      "方針が差し替えられた",
      () => {
        installReadPolicyLikeMain({ isImmediateRequest: () => false });
      },
    ],
  ])(
    "#391 AC-8 重大1: 送り直しが決まった後・送る前に%sら、送らずに（サーバーへの要求は1回のまま）、元の失敗で返す",
    async (_label, change) => {
      const read = respondRead([
        { kind: "status", status: 503, code: "[UNIT_TEST]391元の失敗" },
        { kind: "ok", value: "[UNIT_TEST]391送ってはいけない" },
      ]);
      const dispose = installReadPolicyLikeMain({
        isImmediateRequest: () => false,
      });
      stores.restore.set("verifying");
      const request = await heldRead(read);
      onResendAboutToSend(() => change(dispose));
      stores.restore.set("idle");
      expect(await request.done).toMatchObject({
        state: "rejected",
        error: { status: 503, code: "[UNIT_TEST]391元の失敗" },
      });
      await afterLaterReadRoundTrip();
      expect(read.calls).toBe(1);
    },
  );
});
