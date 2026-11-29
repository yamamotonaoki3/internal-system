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
import {
  apiClient,
  setExpectedUserIdProvider,
} from "../../services/api-client";
import {
  afterLaterReadRoundTrip,
  disposeReadPolicyWorld,
  installReadPolicyLikeMain,
  trackSettled,
  type Settled,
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
  const state = {
    calls: 0,
    answered: 0,
    gates: [] as Promise<void>[],
    /** 受けた要求の想定の利用者のヘッダー（#391 変異 T1・T20） */
    expectedUserIds: [] as (string | null)[],
  };
  const onEnd = ({ request }: { request: Request }) => {
    if (new URL(request.url).pathname === `/api${PATH}`) state.answered += 1;
  };
  server.events.on("request:end", onEnd);
  stopListening.push(() => server.events.removeListener("request:end", onEnd));
  server.use(
    http[method](`/api${PATH}`, async ({ request }) => {
      state.calls += 1;
      state.expectedUserIds.push(request.headers.get("X-Expected-User-Id"));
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

// #391 コードレビュー3回目の重大（利用者の決定：送った後でも取りやめられる形にする。AC-7・AC-8）：
// 送り直しの最中（アダプターに渡した後・応答が返る前）に、読み込み直しが始まる（waiting・reloading）・復元が handedOff になる・方針が解除・差し替えされたら、
// 送り直しを取り消し（中断の信号）、外側の要求を、送り直しの応答を待たずに、すぐ元の失敗で決着させる。信号の中断は、今までどおりの取り消しの形。
// 再び覆われた（prepared）だけなら、送り直しは取り消さず、本当の結果を待つ（計画 4 節の表は、覆いの間に「新しく届いた失敗」を待たせると決めているだけで、
// 送り直しの最中の要求を取り消すとは決めていない。その時に届いた失敗は、また待たせる対象になる）。
// 送り直しは、アダプターの中で答えを止める（遅い送り直しの代わり）。アダプターは中断の信号を受けても答えない（外側の決着が、アダプターの決着に頼らないことを確かめる）。
describe("#391 AC-7・AC-8 重大（3回目）送り直しの最中の変化：送った後でも取りやめ、元の失敗で決着する", () => {
  const ORIGINAL = {
    status: 503,
    code: "[UNIT_TEST]391元の失敗",
    message: "[UNIT_TEST]391元の失敗の文",
  };
  const CANCELED = {
    status: 0,
    code: "NETWORK_ERROR",
    message: "通信できませんでした。接続を確かめてください",
  };
  const stalls: ((outcome: "ok" | "network") => void)[] = [];
  afterEach(() => {
    for (const release of stalls.splice(0)) release("network");
  });

  /** 1回目は 503（元の失敗）。送り直し（2回目から）は、答えを止め、渡された中断の信号を記録する */
  function stallingAdapter() {
    let calls = 0;
    const resendSignals: (AbortSignal | undefined)[] = [];
    const adapter = async (config: InternalAxiosRequestConfig) => {
      calls += 1;
      const call = calls;
      if (call === 1)
        throw new AxiosError(
          "Request failed",
          AxiosError.ERR_BAD_RESPONSE,
          config,
          undefined,
          {
            data: { code: ORIGINAL.code, message: ORIGINAL.message },
            status: ORIGINAL.status,
            statusText: "Service Unavailable",
            headers: {},
            config,
          },
        );
      const signal = config.signal;
      resendSignals.push(signal instanceof AbortSignal ? signal : undefined);
      const outcome = await new Promise<"ok" | "network">((resolve) => {
        stalls.push(resolve);
      });
      if (outcome === "network")
        throw new AxiosError("Network Error", AxiosError.ERR_NETWORK, config);
      return {
        data: { value: `[UNIT_TEST]391送り直しの本当の結果${call}` },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    return { adapter, calls: () => calls, resendSignals };
  }

  /** 覆いの間に失敗させて待たせ、覆いを外して送り直させ、送り直しがアダプターの中で止まるところまで進める */
  async function untilResendInFlight(
    world: ReturnType<typeof stallingAdapter>,
    options: { signal?: AbortSignal } = {},
  ) {
    stores.restore.set("verifying");
    const request = trackSettled(
      apiClient.get(PATH, { adapter: world.adapter, ...options }),
    );
    await vi.waitFor(() => expect(world.calls()).toBe(1));
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    stores.restore.set("idle");
    await vi.waitFor(() => expect(world.calls()).toBe(2));
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    return request;
  }

  /** 決着が、共通の形の普通のオブジェクトの失敗か（内部の印のエラーが外に漏れていない） */
  function expectPlainFailure(settled: Settled<unknown>, error: object) {
    expect(settled).toEqual({ state: "rejected", error });
    expect(settled.state === "rejected" && settled.error).not.toBeInstanceOf(
      Error,
    );
  }

  it.each([
    ["読み込み直しが waiting になった", () => stores.reload.set("waiting")],
    ["読み込み直しが reloading になった", () => stores.reload.set("reloading")],
    ["復元が handedOff になった", () => stores.restore.set("handedOff")],
  ])(
    "#391 AC-7 重大（3回目）: 送り直しがアダプターの中で止まっている間に%sら、送り直しの応答を待たずに、外側の要求は元の失敗（元の状態・コード・文）で決着し、送り直しには中断の信号が届く",
    async (_label, change) => {
      installReadPolicyLikeMain({ isImmediateRequest: () => false });
      const world = stallingAdapter();
      const request = await untilResendInFlight(world);
      change();
      await afterLaterReadRoundTrip();
      expectPlainFailure(request.current(), ORIGINAL);
      expect(world.resendSignals[0]?.aborted).toBe(true);
      expect(world.calls()).toBe(2);
    },
  );

  it.each([
    ["方針が解除された", (dispose: () => void) => dispose()],
    [
      "方針が差し替えられた",
      () => {
        installReadPolicyLikeMain({ isImmediateRequest: () => false });
      },
    ],
  ])(
    "#391 AC-8 重大（3回目）: 送り直しがアダプターの中で止まっている間に%sら、送り直しの応答を待たずに、外側の要求は元の失敗で決着し、送り直しには中断の信号が届く",
    async (_label, change) => {
      const dispose = installReadPolicyLikeMain({
        isImmediateRequest: () => false,
      });
      const world = stallingAdapter();
      const request = await untilResendInFlight(world);
      change(dispose);
      await afterLaterReadRoundTrip();
      expectPlainFailure(request.current(), ORIGINAL);
      expect(world.resendSignals[0]?.aborted).toBe(true);
    },
  );

  it("#391 AC-4 重大（3回目）: 送り直しがアダプターの中で止まっている間に、呼び出し元の信号が中断されたら、送り直しの応答を待たずに、今までどおりの取り消しの形（状態 0・NETWORK_ERROR）で決着する", async () => {
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    const world = stallingAdapter();
    const controller = new AbortController();
    const request = await untilResendInFlight(world, {
      signal: controller.signal,
    });
    controller.abort();
    await afterLaterReadRoundTrip();
    expectPlainFailure(request.current(), CANCELED);
    expect(world.resendSignals[0]?.aborted).toBe(true);
  });

  it("#391 AC-3 重大（3回目）: 送り直しの最中に再び覆われた（prepared）だけなら、送り直しを取り消さず、その本当の結果（成功）で決着する", async () => {
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    const world = stallingAdapter();
    const request = await untilResendInFlight(world);
    stores.restore.set("prepared");
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    expect(world.resendSignals[0]?.aborted ?? false).toBe(false);
    stalls.shift()?.("ok");
    expect(await request.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391送り直しの本当の結果2" } },
    });
  });

  it("#391 AC-1・AC-3 重大（3回目）: 送り直しの最中に再び覆われ、その送り直しが通信の失敗で返ったら、その失敗はまた待たせ、覆いが外れたら新しく送り直す", async () => {
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    const world = stallingAdapter();
    const request = await untilResendInFlight(world);
    stores.restore.set("prepared");
    stalls.shift()?.("network");
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    expect(world.calls()).toBe(2);
    stores.restore.set("idle");
    await vi.waitFor(() => expect(world.calls()).toBe(3));
    stalls.shift()?.("ok");
    expect(await request.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391送り直しの本当の結果3" } },
    });
  });
});

// #391 コードレビュー3回目の重大（Codex の案）：本物の xhr のアダプターを通す形。axios 1.21 の xhr のアダプターは、window.cookieStore が使える
// 同じオリジンの要求では、Cookie の読み取り（cookieStore.get）を待ってから実際に送る。この読み取りを、送り直しのときだけ止めて、
// 「アダプターに渡した後・実際の通信の前」の隙間を作る（cookieStore はブラウザの公開の API。jsdom には無いので、このテストの中だけで足す）。
// その間に読み込み直しが始まったら、送り直しはサーバーに届かず（MSW の受けた要求は1回のまま）、外側の要求は元の失敗で決着する。
describe("#391 AC-7 重大（3回目）本物の xhr のアダプター：Cookie の読み取りを待っている送り直しも、取りやめて元の失敗で決着する", () => {
  let releaseCookie: (() => void) | undefined;
  afterEach(() => {
    releaseCookie?.();
    releaseCookie = undefined;
    Reflect.deleteProperty(window, "cookieStore");
  });

  it("#391 AC-7 重大（3回目）: 送り直しが Cookie の読み取りを待っている間に読み込み直しが始まったら、送り直しはサーバーに届かず、外側の要求は元の失敗で決着する", async () => {
    let holdNext = false;
    let waits = 0;
    Object.defineProperty(window, "cookieStore", {
      configurable: true,
      value: {
        get: () => {
          if (!holdNext) return Promise.resolve(null);
          holdNext = false;
          waits += 1;
          return new Promise<null>((resolve) => {
            releaseCookie = () => resolve(null);
          });
        },
      },
    });
    const read = respondRead([
      { kind: "status", status: 503, code: "[UNIT_TEST]391元の失敗" },
      { kind: "ok", value: "[UNIT_TEST]391届いてはいけない送り直し" },
    ]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const request = await heldRead(read);
    holdNext = true;
    stores.restore.set("idle");
    await vi.waitFor(() => expect(waits).toBe(1));
    stores.reload.set("waiting");
    await afterLaterReadRoundTrip();
    expect(request.current()).toMatchObject({
      state: "rejected",
      error: { status: 503, code: "[UNIT_TEST]391元の失敗" },
    });
    // Cookie の読み取りが終わっても、取りやめた送り直しは送られない
    releaseCookie?.();
    await afterLaterReadRoundTrip();
    expect(read.calls).toBe(1);
  });
});

// #391 変異 T1・T20（絞ったミューテーションの判定 reports/mutation-runs/2026-11-29-pr391/judgement.md。AC-3・AC-4）：
// 送り直しの想定の利用者のヘッダー（X-Expected-User-Id）は、送る時点の提供元の値で付け直す（C-213 の細部 (3)・設計書 access-loss.md の「送り直し（resendHeld）」3）。
// 待っている間に提供元の値が替わったら、実際に送る送り直しには、替わった後の値が付いていなければならない。
// 利用者の ID は架空（testuser_391_ の利用者に当たる、形だけの ULID）。
describe("#391 変異 T1・T20 AC-3・AC-4：送り直しの想定の利用者のヘッダーは、送る時点の値", () => {
  const USER_A = "01JTESTUSER391A0000000PL01";
  const USER_B = "01JTESTUSER391B0000000PL01";
  let provided: string | undefined;
  const ejects: (() => void)[] = [];
  beforeEach(() => {
    provided = USER_A;
    setExpectedUserIdProvider(() => provided);
  });
  afterEach(() => {
    for (const eject of ejects.splice(0)) eject();
    setExpectedUserIdProvider(() => undefined);
  });

  it("#391 変異 T1 AC-3・AC-4: 覆いが外れた直後（確かめ直しの前）に再び覆われたら、送り直しを始めない。待っている間に想定の利用者が替わったら、次に外れたときの送り直しは、替わった後の値のヘッダーで送る", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "ok", value: "[UNIT_TEST]391替わった後の送り直し" },
    ]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const request = await heldRead(read);
    stores.restore.set("idle");
    stores.restore.set("prepared");
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    expect(read.calls).toBe(1);
    provided = USER_B;
    stores.restore.set("idle");
    expect(await request.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391替わった後の送り直し" } },
    });
    expect(read.expectedUserIds).toEqual([USER_A, USER_B]);
  });

  // 不具合の候補（判定の 7）：送り直しの要求のインターセプターを通った後（ヘッダーを付け直した後）、送る直前の確かめで再び覆われて待つ場合。
  // テストが足した要求のインターセプターは、本番のインターセプターより先に動く（axios は、後から足した要求のインターセプターを先に動かす）ので、
  // そこで再び覆うと、本番のインターセプターがヘッダーを付けた後、送る直前の確かめ（beforeResend）で待つ。
  it("#391 変異 T20 AC-3・AC-4（不具合の候補）: 送る直前の確かめで再び覆われて待った送り直しは、待っている間に想定の利用者が替わったら、送る時点の（替わった後の）値のヘッダーで送る", async () => {
    const read = respondRead([
      { kind: "network" },
      { kind: "ok", value: "[UNIT_TEST]391送る時点の値の送り直し" },
    ]);
    installReadPolicyLikeMain({ isImmediateRequest: () => false });
    stores.restore.set("verifying");
    const request = await heldRead(read);
    let armed = true;
    const id = apiClient.interceptors.request.use((config) => {
      if (armed && config.url === PATH) {
        armed = false;
        stores.restore.set("prepared");
      }
      return config;
    });
    ejects.push(() => apiClient.interceptors.request.eject(id));
    stores.restore.set("idle");
    await vi.waitFor(() => expect(armed).toBe(false));
    await afterLaterReadRoundTrip();
    expect(request.current()).toEqual({ state: "pending" });
    expect(read.calls).toBe(1);
    provided = USER_B;
    stores.restore.set("idle");
    expect(await request.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391送る時点の値の送り直し" } },
    });
    expect(read.expectedUserIds).toEqual([USER_A, USER_B]);
  });
});

// #391 変異 T4（判定の表。AC-7）：送り直すと決まった（idle の知らせの直後の確かめ直しで retry になった）後、送り直しの処理が送った後の見張りを付ける前に、
// 引き渡し・読み込み直しの開始になった場合。見張りを付ける時点で取りやめ、送り直しの要求の処理（要求のインターセプター）へ進まずに、元の失敗で決着する
// （設計書の「状態 × 出来事」：handedOff・読み込み直しの waiting・reloading では、送り直しを取りやめ、元の失敗で返す）。
// 隙間は、idle の知らせの後に、マイクロタスクで変化を予約して作る：方針の確かめ直しは idle の知らせの直後の1つのマイクロタスクで動き、
// 送り直しの処理は、その判断の約束の決着を経た、さらに後のマイクロタスクで始まる（変化は、その間に起きる）。
// 送り直しの要求の処理に進んだかは、送り直しの要求だけを止めるインターセプターに届いたかで確かめる（止まると、外側の要求は決着しない）。
// 約束そのもの（見張りを付ける時点で同期で取りやめる）は、page-restore-read-policy.contract.test.ts が、時機に頼らずに確かめる。
describe("#391 変異 T4 AC-7：送り直すと決まった直後、見張りを付ける前の引き渡し・読み込み直しの開始", () => {
  const releases: (() => void)[] = [];
  const ejects: (() => void)[] = [];
  afterEach(() => {
    for (const eject of ejects.splice(0)) eject();
    for (const release of releases.splice(0)) release();
  });

  /** これから PATH に届く要求（= 送り直し）を、要求のインターセプターで止め、届いた数を数える */
  function stallResendInterceptor() {
    let reached = 0;
    const id = apiClient.interceptors.request.use(async (config) => {
      if (config.url === PATH) {
        reached += 1;
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
      }
      return config;
    });
    ejects.push(() => apiClient.interceptors.request.eject(id));
    return { reached: () => reached };
  }

  it.each([
    ["復元が handedOff になった", () => stores.restore.set("handedOff")],
    ["読み込み直しが waiting になった", () => stores.reload.set("waiting")],
    ["読み込み直しが reloading になった", () => stores.reload.set("reloading")],
  ])(
    "#391 変異 T4 AC-7: 送り直すと決まった直後（見張りを付ける前）に%sら、送り直しの要求の処理（要求のインターセプター）へ進まず、元の失敗で決着する",
    async (_label, change) => {
      const read = respondRead([
        { kind: "status", status: 503, code: "[UNIT_TEST]391元の失敗" },
        { kind: "ok", value: "[UNIT_TEST]391送ってはいけない" },
      ]);
      installReadPolicyLikeMain({ isImmediateRequest: () => false });
      stores.restore.set("verifying");
      const request = await heldRead(read);
      const resend = stallResendInterceptor();
      stores.restore.set("idle");
      queueMicrotask(change);
      await afterLaterReadRoundTrip();
      expect(request.current()).toMatchObject({
        state: "rejected",
        error: { status: 503, code: "[UNIT_TEST]391元の失敗" },
      });
      expect(resend.reached()).toBe(0);
      expect(read.calls).toBe(1);
    },
  );
});
