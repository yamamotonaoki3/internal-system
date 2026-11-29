// #391 AC-3・AC-4・AC-7・AC-8（計画 plan391b の 3 節・3-1〜3-3、8-1 の「保留対象」「対象外」「再送成功・再失敗」「共通経路」「再送が401」「再送が409」
// 「取り消し」「再登録」、計画レビュー2回目の軽微1）：共通の API 層（api-client）の、読み取りの失敗の方針を登録する口。
// api-client は機能を知らない。登録した方針に、変換の前の AxiosError で「待たせてよい失敗」だけを渡し、方針の判断（retry・rejectOriginal・cancel）に従う。
// 方針は、ここではテストの差し替え（判断を手で決める）。復元の状態との接続は features/access-loss/page-restore-read-policy*.test.ts で確かめる。
// 期待の値（状態・コード・ヘッダーの名前・メッセージ）は、本番の定義から取り込まず、ここにリテラルで書く。データはすべて架空（testuser_391_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：services/api-client.ts の
//   setReadFailurePolicy(policy: (request: { method: string; url: string; signal?: AbortSignal }) =>
//     Promise<"retry" | "rejectOriginal" | "cancel"> | undefined): () => void
//     （undefined を返したら、待たせずに失敗を返す。url は baseURL を除いた、要求に渡した値。method は大文字・小文字を問わない。
//       返り値は登録の解除。差し替え・解除のときは、前の方針で待っている要求を、元の失敗で返す。古い解除は新しい登録を外さない。繰り返し呼べる）
//   要求の設定 readFailureMode: "immediate"（方針に渡さない）
import {
  AxiosError,
  CanceledError,
  type InternalAxiosRequestConfig,
} from "axios";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  afterLaterReadRoundTrip,
  trackAbortListeners,
  trackSettled,
  type Settled,
} from "../test/read-policy-harness";
import { server } from "../test/server";
import {
  apiClient,
  setExpectedUserIdProvider,
  setReadFailurePolicy,
  setSessionUserMismatchHandler,
  setUnauthenticatedHandler,
  type ReadFailureRequest,
} from "./api-client";

type Decision = "retry" | "rejectOriginal" | "cancel";
type FailureRequest = { method: string; url: string; signal?: unknown };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** 呼ばれるたびに、判断を待つ約束を返す方針（判断はテストが decide で決める）。declineAfter 回目以降は待たせない（undefined） */
function holdingPolicy(declineAfter = Infinity) {
  const requests: FailureRequest[] = [];
  const decisions: ReturnType<typeof deferred<Decision>>[] = [];
  const policy = vi.fn((request: FailureRequest) => {
    requests.push(request);
    if (requests.length > declineAfter) return undefined;
    const decision = deferred<Decision>();
    decisions.push(decision);
    return decision.promise;
  });
  return {
    policy,
    requests,
    decide: (index: number, decision: Decision) => {
      const target = decisions[index];
      if (target === undefined)
        throw new Error(`[UNIT_TEST]391 ${index} 番目の判断の待ちがありません`);
      target.resolve(decision);
    },
  };
}

const disposers: (() => void)[] = [];

function register(policy: Parameters<typeof setReadFailurePolicy>[0]) {
  const dispose = setReadFailurePolicy(policy);
  disposers.push(dispose);
  return dispose;
}

const PATH = "/test-391/read";

/** 架空の API の受けた要求。answers を先頭から使い、空なら成功（{ value: n }） */
type Answer =
  | { kind: "ok"; body?: unknown }
  | { kind: "network" }
  | { kind: "status"; status: number; code?: string };

function respondRead(
  method: "get" | "head" | "options" | "post" | "put" | "patch" | "delete",
  answers: Answer[],
) {
  const seen: {
    requestId: string | null;
    expectedUserId: string | null;
    custom: string | null;
    search: string;
  }[] = [];
  server.use(
    http[method](`/api${PATH}`, ({ request }) => {
      const url = new URL(request.url);
      seen.push({
        requestId: request.headers.get("X-Request-Id"),
        expectedUserId: request.headers.get("X-Expected-User-Id"),
        custom: request.headers.get("X-Test-391"),
        search: url.search,
      });
      const answer = answers.shift() ?? { kind: "ok" };
      if (answer.kind === "network") return HttpResponse.error();
      if (answer.kind === "status")
        return HttpResponse.json(
          answer.code === undefined
            ? { message: "[UNIT_TEST]391コードなし" }
            : { code: answer.code, message: "[UNIT_TEST]391失敗" },
          { status: answer.status },
        );
      return HttpResponse.json(answer.body ?? { value: seen.length });
    }),
  );
  return seen;
}

/** アダプターで、通信の失敗・時間切れ・取り消し・実装の例外を作る（呼ばれた回数を数える。2回目からは成功） */
function failingAdapter(
  first: (config: InternalAxiosRequestConfig) => unknown,
) {
  let calls = 0;
  const adapter = async (config: InternalAxiosRequestConfig) => {
    calls += 1;
    if (calls === 1) throw first(config);
    return {
      data: { value: calls },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };
  return { adapter, calls: () => calls };
}

beforeEach(() => {
  setUnauthenticatedHandler(() => undefined);
  setSessionUserMismatchHandler(() => undefined);
  setExpectedUserIdProvider(() => undefined);
});
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
});

describe("#391 AC-1・AC-2 計画 8-1 保留対象：変換の前の AxiosError で、GET の通信の失敗・時間切れ・5xx だけを方針に渡す", () => {
  it.each([
    ["通信の失敗", { kind: "network" }],
    ["500", { kind: "status", status: 500, code: "INTERNAL_ERROR" }],
    ["503", { kind: "status", status: 503, code: "SERVICE_UNAVAILABLE" }],
    ["599（5xx の上の境界）", { kind: "status", status: 599 }],
  ] as [string, Answer][])(
    "#391 AC-1・AC-2: GET が%sなら、方針に { method: get, url, signal } を1回渡し、判断が出るまで決着しない",
    async (_label, answer) => {
      const seen = respondRead("get", [answer]);
      const holding = holdingPolicy();
      register(holding.policy);
      const controller = new AbortController();
      const request = trackSettled(
        apiClient.get(PATH, { signal: controller.signal }),
      );
      await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
      await afterLaterReadRoundTrip();
      expect(request.current()).toEqual({ state: "pending" });
      expect(seen).toHaveLength(1);
      const passed = holding.requests[0];
      expect(passed?.method.toLowerCase()).toBe("get");
      expect(passed?.url).toBe(PATH);
      expect(passed?.signal).toBe(controller.signal);
      holding.decide(0, "rejectOriginal");
      expect((await request.done).state).toBe("rejected");
    },
  );

  it.each([
    ["ECONNABORTED", "ECONNABORTED"],
    ["ETIMEDOUT", "ETIMEDOUT"],
    ["ERR_NETWORK", "ERR_NETWORK"],
  ])(
    "#391 AC-1・AC-2: GET の時間切れ・通信の失敗（AxiosError の %s）も、方針に渡して待つ",
    async (_label, code) => {
      const failing = failingAdapter(
        (config) => new AxiosError("[UNIT_TEST]391時間切れ", code, config),
      );
      const holding = holdingPolicy();
      register(holding.policy);
      const request = trackSettled(
        apiClient.get(PATH, { adapter: failing.adapter }),
      );
      await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
      await afterLaterReadRoundTrip();
      expect(request.current()).toEqual({ state: "pending" });
      holding.decide(0, "rejectOriginal");
      expect(await request.done).toMatchObject({
        state: "rejected",
        error: { status: 0 },
      });
      expect(failing.calls()).toBe(1);
    },
  );
});

describe("#391 AC-4 計画 8-1 対象外：方針に渡さず、これまでどおりの失敗・成功を返す", () => {
  it("#391 AC-4: 方針を登録していなければ、GET の通信の失敗は、これまでどおり状態 0・NETWORK_ERROR で返る（今の main と同じ）", async () => {
    respondRead("get", [{ kind: "network" }]);
    await expect(apiClient.get(PATH)).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
      message: "通信できませんでした。接続を確かめてください",
    });
  });

  it("#391 AC-4: 成功は方針に渡さず、そのまま返す", async () => {
    respondRead("get", [{ kind: "ok", body: { value: "[UNIT_TEST]391成功" } }]);
    const holding = holdingPolicy();
    register(holding.policy);
    await expect(apiClient.get(PATH)).resolves.toMatchObject({
      data: { value: "[UNIT_TEST]391成功" },
    });
    expect(holding.policy).not.toHaveBeenCalled();
  });

  it.each([
    [400, "VALIDATION_ERROR"],
    [401, "UNAUTHENTICATED"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
    [409, "SESSION_USER_MISMATCH"],
    [422, "VALIDATION_ERROR"],
    [429, "RATE_LIMITED"],
    [499, undefined],
  ] as [number, string | undefined][])(
    "#391 AC-4: GET の %i（%s）は方針に渡さず、すぐに同じ状態の失敗で返る",
    async (status, code) => {
      respondRead("get", [{ kind: "status", status, code }]);
      const holding = holdingPolicy();
      register(holding.policy);
      await expect(apiClient.get(PATH)).rejects.toMatchObject({
        status,
        code: code ?? "UNKNOWN_ERROR",
      });
      expect(holding.policy).not.toHaveBeenCalled();
    },
  );

  it.each(["post", "put", "patch", "delete", "head", "options"] as const)(
    "#391 AC-4: GET 以外（%s）の通信の失敗は方針に渡さず、すぐに状態 0 で返る",
    async (method) => {
      respondRead(method, [{ kind: "network" }]);
      const holding = holdingPolicy();
      register(holding.policy);
      await expect(
        apiClient.request({ method, url: PATH, data: { value: 1 } }),
      ).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR" });
      expect(holding.policy).not.toHaveBeenCalled();
    },
  );

  it("#391 AC-5: 要求の設定 readFailureMode: immediate の GET は、通信の失敗・5xx でも方針に渡さない", async () => {
    respondRead("get", [
      { kind: "network" },
      { kind: "status", status: 503, code: "SERVICE_UNAVAILABLE" },
    ]);
    const holding = holdingPolicy();
    register(holding.policy);
    await expect(
      apiClient.get(PATH, { readFailureMode: "immediate" }),
    ).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR" });
    await expect(
      apiClient.get(PATH, { readFailureMode: "immediate" }),
    ).rejects.toMatchObject({ status: 503, code: "SERVICE_UNAVAILABLE" });
    expect(holding.policy).not.toHaveBeenCalled();
  });

  it.each([
    [
      "設定の誤り（応答の無い AxiosError。ERR_BAD_OPTION）",
      (config: InternalAxiosRequestConfig) =>
        new AxiosError("[UNIT_TEST]391設定の誤り", "ERR_BAD_OPTION", config),
    ],
    [
      "実装の例外（AxiosError でない Error）",
      () => new Error("[UNIT_TEST]391実装の例外"),
    ],
  ])(
    "#391 AC-4: 応答が無いだけの失敗でも、%sは方針に渡さない（待たせない）",
    async (_label, make) => {
      const failing = failingAdapter(make);
      const holding = holdingPolicy();
      register(holding.policy);
      const request = trackSettled(
        apiClient.get(PATH, { adapter: failing.adapter }),
      );
      expect((await request.done).state).toBe("rejected");
      expect(holding.policy).not.toHaveBeenCalled();
      expect(failing.calls()).toBe(1);
    },
  );
});

// 計画レビュー2回目の軽微1：取り消しの変換の結果（状態 0・NETWORK_ERROR）は変えない。保留するかの見分けは、変換の前の AxiosError で行う
describe("#391 AC-4 計画 8-1 取り消し・計画レビュー2回目の軽微1：取り消しは方針に渡さず、送り直さず、変換の結果は今までと同じ", () => {
  const CANCELED_FORM = {
    status: 0,
    code: "NETWORK_ERROR",
    message: "通信できませんでした。接続を確かめてください",
  };

  it("#391 AC-4 軽微1: 方針を登録していないとき、初めから取り消された GET の失敗は、状態 0・NETWORK_ERROR（今の main と同じ）", async () => {
    const seen = respondRead("get", []);
    const controller = new AbortController();
    controller.abort();
    await expect(
      apiClient.get(PATH, { signal: controller.signal }),
    ).rejects.toMatchObject(CANCELED_FORM);
    expect(seen).toHaveLength(0);
  });

  it("#391 AC-4 軽微1: 方針を登録していても、初めから取り消された GET は方針に渡さず、失敗の形は状態 0・NETWORK_ERROR のまま。401・409 の処理は呼ばない", async () => {
    const seen = respondRead("get", []);
    const holding = holdingPolicy();
    register(holding.policy);
    const onUnauthenticated = vi.fn();
    const onMismatch = vi.fn();
    setUnauthenticatedHandler(onUnauthenticated);
    setSessionUserMismatchHandler(onMismatch);
    const controller = new AbortController();
    controller.abort();
    await expect(
      apiClient.get(PATH, { signal: controller.signal }),
    ).rejects.toMatchObject(CANCELED_FORM);
    expect(holding.policy).not.toHaveBeenCalled();
    expect(seen).toHaveLength(0);
    expect(onUnauthenticated).not.toHaveBeenCalled();
    expect(onMismatch).not.toHaveBeenCalled();
  });

  it("#391 AC-4 軽微1: 送信の途中で取り消された GET（CanceledError）も方針に渡さず、送り直さない。失敗の形は状態 0・NETWORK_ERROR のまま", async () => {
    const holding = holdingPolicy();
    register(holding.policy);
    let calls = 0;
    const controller = new AbortController();
    const adapter = (config: InternalAxiosRequestConfig) => {
      calls += 1;
      return new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener("abort", () =>
          reject(new CanceledError(undefined, undefined, config)),
        );
      });
    };
    const request = apiClient.get(PATH, { signal: controller.signal, adapter });
    await vi.waitFor(() => expect(calls).toBe(1));
    controller.abort();
    await expect(request).rejects.toMatchObject(CANCELED_FORM);
    expect(holding.policy).not.toHaveBeenCalled();
    expect(calls).toBe(1);
  });

  it("#391 AC-4: 方針が cancel と判断したら、送り直さずに失敗（状態 0）で返す", async () => {
    const seen = respondRead("get", [{ kind: "network" }]);
    const holding = holdingPolicy();
    register(holding.policy);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "cancel");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 0 },
    });
    await afterLaterReadRoundTrip();
    expect(seen).toHaveLength(1);
  });

  it("#391 AC-4: 方針が retry と判断しても、送り直す直前に信号が中断済みなら、送り直さずに失敗（状態 0）で返す", async () => {
    const seen = respondRead("get", [{ kind: "network" }]);
    const holding = holdingPolicy();
    register(holding.policy);
    const controller = new AbortController();
    const request = trackSettled(
      apiClient.get(PATH, { signal: controller.signal }),
    );
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    controller.abort();
    holding.decide(0, "retry");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 0 },
    });
    await afterLaterReadRoundTrip();
    expect(seen).toHaveLength(1);
  });
});

describe("#391 AC-3 計画 8-1 再送成功・再失敗：retry なら新しい GET を1回送り、その実際の結果を返す", () => {
  it("#391 AC-3: 送り直しが成功すれば、その応答（新しい取得の結果）で成功する。要求は合わせて2回", async () => {
    const seen = respondRead("get", [
      { kind: "network" },
      { kind: "ok", body: { value: "[UNIT_TEST]391送り直しの結果" } },
    ]);
    const holding = holdingPolicy();
    register(holding.policy);
    const request = apiClient.get(PATH);
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "retry");
    await expect(request).resolves.toMatchObject({
      data: { value: "[UNIT_TEST]391送り直しの結果" },
    });
    expect(seen).toHaveLength(2);
  });

  it("#391 AC-3: 送り直しも失敗し、方針が待たせない（undefined）なら、その失敗を返す。自動の再試行を足さない（要求は合わせて2回）", async () => {
    const seen = respondRead("get", [
      { kind: "network" },
      { kind: "status", status: 503, code: "[UNIT_TEST]391送り直しの失敗" },
    ]);
    const holding = holdingPolicy(1);
    register(holding.policy);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "retry");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 503, code: "[UNIT_TEST]391送り直しの失敗" },
    });
    await afterLaterReadRoundTrip();
    expect(seen).toHaveLength(2);
  });

  it("#391 AC-7: rejectOriginal なら、送り直さず、元の失敗（変換は1回）で返す", async () => {
    const seen = respondRead("get", [
      { kind: "status", status: 503, code: "[UNIT_TEST]391元の失敗" },
    ]);
    const holding = holdingPolicy();
    register(holding.policy);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "rejectOriginal");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 503, code: "[UNIT_TEST]391元の失敗" },
    });
    await afterLaterReadRoundTrip();
    expect(seen).toHaveLength(1);
  });

  it("#391 AC-3: 送り直しは、元の GET の接続先・パラメーター・呼び出し元のヘッダーを保つ", async () => {
    const seen = respondRead("get", [{ kind: "network" }, { kind: "ok" }]);
    const holding = holdingPolicy();
    register(holding.policy);
    const request = apiClient.get(PATH, {
      params: { cursor: "[UNIT_TEST]391c1" },
      headers: { "X-Test-391": "[UNIT_TEST]391-header" },
    });
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "retry");
    await request;
    expect(seen).toHaveLength(2);
    expect(seen[1]?.search).toBe(seen[0]?.search);
    expect(new URLSearchParams(seen[1]?.search).get("cursor")).toBe(
      "[UNIT_TEST]391c1",
    );
    expect(seen[1]?.custom).toBe("[UNIT_TEST]391-header");
  });
});

describe("#391 AC-4 計画 8-1 共通経路：送り直しも apiClient の要求のインターセプターを通る", () => {
  const USER_A = "01JTESTUSER391A00000000001";
  const USER_B = "01JTESTUSER391B00000000001";

  it("#391 AC-4: 送り直しには新しいリクエスト ID が付き、想定の利用者は、送り直す時点の提供元の値になる", async () => {
    const seen = respondRead("get", [{ kind: "network" }, { kind: "ok" }]);
    let provided: string | undefined = USER_A;
    setExpectedUserIdProvider(() => provided);
    const holding = holdingPolicy();
    register(holding.policy);
    const request = apiClient.get(PATH);
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    provided = USER_B;
    holding.decide(0, "retry");
    await request;
    expect(seen).toHaveLength(2);
    expect(seen[0]?.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[1]?.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(seen[1]?.requestId).not.toBe(seen[0]?.requestId);
    expect(seen[0]?.expectedUserId).toBe(USER_A);
    expect(seen[1]?.expectedUserId).toBe(USER_B);
  });

  it("#391 AC-4: 送り直す時点の提供元が値を返さなければ、元の要求の想定の利用者のヘッダーを残さない", async () => {
    const seen = respondRead("get", [{ kind: "network" }, { kind: "ok" }]);
    let provided: string | undefined = USER_A;
    setExpectedUserIdProvider(() => provided);
    const holding = holdingPolicy();
    register(holding.policy);
    const request = apiClient.get(PATH);
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    provided = undefined;
    holding.decide(0, "retry");
    await request;
    expect(seen[0]?.expectedUserId).toBe(USER_A);
    expect(seen[1]?.expectedUserId).toBeNull();
  });
});

describe("#391 AC-4 計画 8-1 再送が401・再送が409：共通の処理を1回だけ動かし、失敗の形を変えない", () => {
  it("#391 AC-4: 送り直しが 401 なら、401 の共通の処理を1回だけ呼び、状態 401 の失敗で返す（外側で変換し直さない）", async () => {
    respondRead("get", [
      { kind: "network" },
      { kind: "status", status: 401, code: "UNAUTHENTICATED" },
    ]);
    const onUnauthenticated = vi.fn();
    setUnauthenticatedHandler(onUnauthenticated);
    const holding = holdingPolicy(1);
    register(holding.policy);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "retry");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 401, code: "UNAUTHENTICATED" },
    });
    await afterLaterReadRoundTrip();
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    expect(onUnauthenticated.mock.calls[0]?.[0]).toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });
  });

  it("#391 AC-4: 送り直しが 409 SESSION_USER_MISMATCH なら、既存の確かめの処理を1回だけ呼ぶ（401 の処理は呼ばない）", async () => {
    respondRead("get", [
      { kind: "network" },
      { kind: "status", status: 409, code: "SESSION_USER_MISMATCH" },
    ]);
    const onMismatch = vi.fn();
    const onUnauthenticated = vi.fn();
    setSessionUserMismatchHandler(onMismatch);
    setUnauthenticatedHandler(onUnauthenticated);
    const holding = holdingPolicy(1);
    register(holding.policy);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "retry");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 409, code: "SESSION_USER_MISMATCH" },
    });
    await afterLaterReadRoundTrip();
    expect(onMismatch).toHaveBeenCalledTimes(1);
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it("#391 AC-4: 送り直しが 409 CONFLICT なら、食い違いの処理を呼ばない（競合として区別される）", async () => {
    respondRead("get", [
      { kind: "network" },
      { kind: "status", status: 409, code: "CONFLICT" },
    ]);
    const onMismatch = vi.fn();
    setSessionUserMismatchHandler(onMismatch);
    const holding = holdingPolicy(1);
    register(holding.policy);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "retry");
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 409, code: "CONFLICT" },
    });
    expect(onMismatch).not.toHaveBeenCalled();
  });
});

describe("#391 AC-7・AC-8 計画 8-1 再登録・解除：待ちを残さず、古い解除で新しい登録を外さない", () => {
  it("#391 AC-8: 解除の後は、方針に渡さない（GET の通信の失敗は、すぐに返る）", async () => {
    respondRead("get", [{ kind: "network" }]);
    const holding = holdingPolicy();
    const dispose = register(holding.policy);
    dispose();
    await expect(apiClient.get(PATH)).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
    expect(holding.policy).not.toHaveBeenCalled();
  });

  it("#391 AC-7・AC-8: 待っている間に方針を解除したら、その要求を元の失敗で返す（送り直さない）。解除は繰り返し呼べる", async () => {
    const seen = respondRead("get", [
      { kind: "status", status: 503, code: "[UNIT_TEST]391元の失敗" },
    ]);
    const holding = holdingPolicy();
    const dispose = register(holding.policy);
    const request = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    dispose();
    dispose();
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 503, code: "[UNIT_TEST]391元の失敗" },
    });
    // 解除の後に判断が出ても、送り直さない
    holding.decide(0, "retry");
    await afterLaterReadRoundTrip();
    expect(seen).toHaveLength(1);
  });

  it("#391 AC-7・AC-8: 方針を差し替えたら、前の方針で待っている要求を元の失敗で返し、後の失敗は新しい方針だけに渡す。古い解除は新しい登録を外さない", async () => {
    const seen = respondRead("get", [{ kind: "network" }, { kind: "network" }]);
    const first = holdingPolicy();
    const disposeFirst = register(first.policy);
    const held = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(first.requests).toHaveLength(1));
    const second = holdingPolicy();
    register(second.policy);
    expect(await held.done).toMatchObject({
      state: "rejected",
      error: { status: 0, code: "NETWORK_ERROR" },
    });
    disposeFirst();
    const next = trackSettled(apiClient.get(PATH));
    await vi.waitFor(() => expect(second.requests).toHaveLength(1));
    await afterLaterReadRoundTrip();
    expect(first.requests).toHaveLength(1);
    expect(next.current()).toEqual({ state: "pending" });
    second.decide(0, "rejectOriginal");
    expect((await next.done).state).toBe("rejected");
    expect(seen).toHaveLength(2);
  });
});

// #391 コードレビュー2回目の重大1（AC-7・AC-8）：方針の送る直前の確かめ（setReadFailurePolicy の beforeResend）が「いま送ってよい」（undefined）と
// 答えた後、実際の送信（アダプターの呼び出し）の前に、状態が変わる場合。
// 隙間は、beforeResend が答えるときに、queueMicrotask で変化（方針の解除・読み込み直しの開始・信号の中断）を予約して作る。
//   正しい実装（確かめと送信の間に await を挟まない）：送信が先に起き、予約した変化は送った後に起きる（送ったことが正しい）
//   誤った実装（間に await を挟む）：予約した変化が送信より先に起き、それでも送る
// 期待は、順序の数に頼らず、仕様の不変条件で書く：「変化が起きた後に、送り直しを送っていない」（AC-7：読み込み直しが始まった後・
// AC-8：方針の解除の後・取り消しの後に、送り直しを送らない）。送信が変化より前なら、その結果で決着してよい。どちらの場合も、待ちを残さない。
// 送信は、アダプターが呼ばれた時点で記録する（MSW の受信は、XHR の非同期の後になるので、送った時点の記録に使えない）。
describe("#391 AC-7・AC-8 重大1（2回目）方針が「いま送ってよい」と答えた後・実際の送信の前の変化", () => {
  const stalls: (() => void)[] = [];
  afterEach(() => {
    for (const release of stalls.splice(0)) release();
  });

  /** 元の失敗（1回目の応答）。取りやめたときの決着は、この形と一致しなければならない */
  const ORIGINAL = {
    status: 503,
    code: "[UNIT_TEST]391元の失敗",
    message: "[UNIT_TEST]391元の失敗の文",
  };
  /** 変化より先に送った送り直しの、本当の結果（成功） */
  const RESENT = { value: "[UNIT_TEST]391変化の前に送った送り直し" };
  /** 取り消しの形（今までと同じ。計画レビュー2回目の軽微1） */
  const CANCELED = {
    status: 0,
    code: "NETWORK_ERROR",
    message: "通信できませんでした。接続を確かめてください",
  };

  /**
   * 決着を、照合できる形にする。失敗は、共通の形（ApiError。Error のインスタンスでない普通のオブジェクト）かを含めて写す
   * （内部の印のエラー〔送り直しの取りやめ〕が外に漏れたら、isError が真になり、どの許される結果とも一致しない）
   */
  function outcomeOf(settled: Settled<{ data: unknown }>) {
    if (settled.state === "resolved")
      return { state: "resolved", data: settled.value.data };
    if (settled.state === "rejected")
      return {
        state: "rejected",
        isError: settled.error instanceof Error,
        error: settled.error,
      };
    return settled;
  }

  /**
   * 1回目は 503（元の失敗）。2回目からは送り直し：送った時点で、変化が既に起きていたかを記録する。
   * 変化の後に送られた送り直しは、答えずに止める（遅い送り直しの代わり。読み込み直しを待たせる形）
   */
  function resendAdapter(
    changedAlready: (config: InternalAxiosRequestConfig) => boolean,
  ) {
    let calls = 0;
    const sends: { afterChange: boolean }[] = [];
    const adapter = async (config: InternalAxiosRequestConfig) => {
      calls += 1;
      if (calls === 1)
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
      const afterChange = changedAlready(config);
      sends.push({ afterChange });
      if (afterChange) {
        await new Promise<void>((resolve) => {
          stalls.push(resolve);
        });
        throw new AxiosError("Network Error", AxiosError.ERR_NETWORK, config);
      }
      return {
        data: RESENT,
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    return { adapter, sends };
  }

  it.each([
    "方針の解除",
    "読み込み直しの開始（方針の確かめが、以後 rejectOriginal と答える）",
  ])(
    "#391 AC-7・AC-8 重大1: 送る直前の確かめが「いま送る」と答えた後に、送信より先に%sが起きたら、その送り直しを送らない（変化の後の送信が無い）。外側の要求は決着する",
    async (label) => {
      let changed = false;
      const world = resendAdapter(() => changed);
      const holding = holdingPolicy(1);
      let checks = 0;
      let dispose: () => void = () => undefined;
      const change = () => {
        changed = true;
        if (label === "方針の解除") dispose();
      };
      dispose = setReadFailurePolicy(holding.policy, {
        beforeResend: () => {
          checks += 1;
          if (changed) return Promise.resolve("rejectOriginal");
          queueMicrotask(change);
          return undefined;
        },
      });
      disposers.push(dispose);
      const request = trackSettled(
        apiClient.get(PATH, { adapter: world.adapter }),
      );
      await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
      holding.decide(0, "retry");
      await vi.waitFor(() => expect(checks).toBeGreaterThan(0));
      await vi.waitFor(() => expect(changed).toBe(true));
      await afterLaterReadRoundTrip();
      expect(world.sends.filter((send) => send.afterChange)).toEqual([]);
      expect(request.current().state).not.toBe("pending");
      // 正しい実装が取りうる決着は2つだけ（それ以外は失敗にする）：
      //   変化より先に送った → その送り直しの本当の結果（計画 3-3）
      //   送らずに取りやめた、または送った後の解除・読み込み直しの開始で取り消した → 元の失敗（計画 4 節の表。元の状態・元のコード）
      expect([
        { state: "resolved", data: RESENT },
        { state: "rejected", isError: false, error: ORIGINAL },
      ]).toContainEqual(outcomeOf(await request.done));
    },
  );

  it("#391 AC-4・AC-7 重大1: 送る直前の確かめが「いま送る」と答えた後に、送信より先に信号が中断されたら、その送り直しを送らない（中断の後の送信が無い）。外側の要求は決着する", async () => {
    const controller = new AbortController();
    const world = resendAdapter((config) => config.signal?.aborted === true);
    const holding = holdingPolicy(1);
    let checks = 0;
    disposers.push(
      setReadFailurePolicy(holding.policy, {
        beforeResend: () => {
          checks += 1;
          queueMicrotask(() => controller.abort());
          return undefined;
        },
      }),
    );
    const request = trackSettled(
      apiClient.get(PATH, {
        adapter: world.adapter,
        signal: controller.signal,
      }),
    );
    await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
    holding.decide(0, "retry");
    await vi.waitFor(() => expect(checks).toBeGreaterThan(0));
    await vi.waitFor(() => expect(controller.signal.aborted).toBe(true));
    await afterLaterReadRoundTrip();
    expect(world.sends.filter((send) => send.afterChange)).toEqual([]);
    expect(request.current().state).not.toBe("pending");
    // 信号の中断は、送る前でも送った後でも、取り消しで決着する（計画 3-2）。形は今までの取り消しと同じ（軽微1）。成功・元の失敗にはしない
    expect(outcomeOf(await request.done)).toEqual({
      state: "rejected",
      isError: false,
      error: CANCELED,
    });
  });
});

// #391 変異 T6〜T9・T12〜T19（絞ったミューテーションの判定 reports/mutation-runs/2026-11-29-pr391/judgement.md の表）：
// 共通の API の層の、待たせてよい失敗の見分け・送り直し・後始末を、口（setReadFailurePolicy）に渡す方針・送る前の確かめ・送った後の見張りを
// テストの差し替えにして確かめる。期待の出どころ：C-213 の細部 (1)〜(4)、ADR-0039 の決定、設計書 docs/design/access-loss.md の
// 「覆いの間の通常の読み取りの失敗」の「ファイルと役割」「待たせるものと、待たせないもの」「状態 × 出来事」「送り直し（resendHeld）」、AC-1〜AC-4・AC-7・AC-8。
// 待たせたものは、必ず本当の結果・元の失敗・取り消しのどれかで決着させ（テストの終わりに待ちを残さない）、処理の終わりは外から分かる条件で待つ。
// 未処理の拒否（Promise の失敗の放置）は、このブロックの間だけ記録して、作らないことを確かめる（vitest 自身の検出は、そのまま働く）。
describe("#391 変異 共通の API の層の、待たせる失敗の見分け・送り直し・後始末", () => {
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
  const releases: (() => void)[] = [];
  const ejects: (() => void)[] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  beforeEach(() => {
    unhandled.splice(0);
    process.on("unhandledRejection", onUnhandled);
  });
  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    for (const eject of ejects.splice(0)) eject();
    for (const release of releases.splice(0)) release();
  });

  type Step = "original" | "network" | "notFound" | "ok" | "stall";

  function responseError(
    config: InternalAxiosRequestConfig,
    status: number,
    data: unknown,
  ) {
    return new AxiosError(
      "Request failed",
      status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      config,
      undefined,
      { data, status, statusText: "[UNIT_TEST]391", headers: {}, config },
    );
  }

  /**
   * サーバーの代わりのアダプター。呼ばれるたびに steps を先頭から使う（空なら成功）。
   * original：元の失敗（503）。notFound：待たせない 404。stall：答えを止め、後始末で通信の失敗として終わらせる。
   * sends は、アダプターに渡った要求の設定（送った回数と、そのときの信号）
   */
  function scriptedAdapter(steps: Step[]) {
    const sends: InternalAxiosRequestConfig[] = [];
    const adapter = async (config: InternalAxiosRequestConfig) => {
      sends.push(config);
      const step = steps.shift() ?? "ok";
      if (step === "stall")
        await new Promise<void>((resolve) => {
          releases.push(resolve);
        });
      if (step === "original")
        throw responseError(config, ORIGINAL.status, {
          code: ORIGINAL.code,
          message: ORIGINAL.message,
        });
      if (step === "notFound")
        throw responseError(config, 404, {
          code: "NOT_FOUND",
          message: "[UNIT_TEST]391見つからない",
        });
      if (step === "network" || step === "stall")
        throw new AxiosError("Network Error", AxiosError.ERR_NETWORK, config);
      return {
        data: { value: `[UNIT_TEST]391送り直し${sends.length}` },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    };
    return { adapter, sends };
  }

  /**
   * これから PATH に届く要求（= 送り直し。元の要求は既に通った）が、要求のインターセプターに届いた数を数える。
   * stall なら、そこで止める（止まると、外側の要求は決着しない。後始末で放す）。
   * テストが足したインターセプターは、本番のインターセプターより先に動く
   */
  function interceptResend(options: { stall: boolean }) {
    let reached = 0;
    const id = apiClient.interceptors.request.use(async (config) => {
      if (config.url === PATH) {
        reached += 1;
        if (options.stall)
          await new Promise<void>((resolve) => {
            releases.push(resolve);
          });
      }
      return config;
    });
    ejects.push(() => apiClient.interceptors.request.eject(id));
    return { reached: () => reached };
  }

  /** 決着を照合できる形にする。失敗は、共通の形（Error のインスタンスでない普通のオブジェクト）かを含めて写す */
  function plainOutcome(settled: Settled<{ data: unknown }>) {
    if (settled.state === "resolved")
      return { state: "resolved", data: settled.value.data };
    if (settled.state === "rejected")
      return {
        state: "rejected",
        isError: settled.error instanceof Error,
        error: settled.error,
      };
    return settled;
  }

  describe("#391 変異 T6 AC-4：送り直しのリクエスト ID は、送る時点の新しい値", () => {
    it.each([
      ["呼び出し元がリクエスト ID を指定していない", false],
      [
        "呼び出し元の設定の X-Request-Id が false（axios の型で許される値）",
        true,
      ],
    ] as const)(
      "#391 変異 T6 AC-4: %s GET を待たせて送り直すと、送り直しには、要求のインターセプターが付けた新しいリクエスト ID が付く",
      async (_label, optedOut) => {
        const seen = respondRead("get", [{ kind: "network" }, { kind: "ok" }]);
        const holding = holdingPolicy();
        register(holding.policy);
        const request = optedOut
          ? apiClient.get(PATH, { headers: { "X-Request-Id": false } })
          : apiClient.get(PATH);
        await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
        holding.decide(0, "retry");
        await request;
        expect(seen).toHaveLength(2);
        expect(seen[1]?.requestId).toMatch(/^[0-9a-f-]{36}$/);
        expect(seen[1]?.requestId).not.toBe(seen[0]?.requestId);
      },
    );
  });

  describe("#391 変異 T7・T8・T9 AC-4：待たせてよい失敗でなければ、方針に渡さず、すぐに共通の形で返す", () => {
    it.each([
      ["設定も code も持たない", () => new Error("[UNIT_TEST]391実装の例外")],
      [
        "GET の設定と、通信の失敗の code を持つ",
        (config: InternalAxiosRequestConfig) =>
          Object.assign(new Error("[UNIT_TEST]391実装の例外"), {
            config,
            code: "ERR_NETWORK",
          }),
      ],
    ])(
      "#391 変異 T7 AC-4: AxiosError でない例外（%s）は、方針に渡さず、すぐに共通の形（状態 0・NETWORK_ERROR。Error のインスタンスでない）で返す",
      async (_label, make) => {
        const failing = failingAdapter(make);
        const holding = holdingPolicy();
        register(holding.policy);
        const request = trackSettled(
          apiClient.get(PATH, { adapter: failing.adapter }),
        );
        await afterLaterReadRoundTrip();
        expect(plainOutcome(request.current())).toMatchObject({
          state: "rejected",
          isError: false,
          error: CANCELED,
        });
        expect(holding.policy).not.toHaveBeenCalled();
        expect(failing.calls()).toBe(1);
      },
    );

    it("#391 変異 T8 AC-4: 信号が AbortSignal でない（形だけが同じ）GET の 503 は、待つ間の中断を見張れないので方針に渡さず、元の失敗ですぐに返る", async () => {
      const world = scriptedAdapter(["original"]);
      const holding = holdingPolicy();
      register(holding.policy);
      const structural = {
        aborted: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      const request = trackSettled(
        apiClient.get(PATH, { adapter: world.adapter, signal: structural }),
      );
      await afterLaterReadRoundTrip();
      expect(plainOutcome(request.current())).toEqual({
        state: "rejected",
        isError: false,
        error: ORIGINAL,
      });
      expect(holding.policy).not.toHaveBeenCalled();
      expect(world.sends).toHaveLength(1);
    });

    it("#391 変異 T9 AC-1・AC-2・AC-4: HTTP の状態 600（5xx の上の境界の外）の失敗は、方針に渡さず、すぐに同じ状態の失敗で返る", async () => {
      const failing = failingAdapter((config) =>
        responseError(config, 600, { code: "[UNIT_TEST]391状態600" }),
      );
      const holding = holdingPolicy();
      register(holding.policy);
      const request = trackSettled(
        apiClient.get(PATH, { adapter: failing.adapter }),
      );
      await afterLaterReadRoundTrip();
      expect(request.current()).toMatchObject({
        state: "rejected",
        error: { status: 600, code: "[UNIT_TEST]391状態600" },
      });
      expect(holding.policy).not.toHaveBeenCalled();
    });
  });

  describe("#391 変異 T12・T13 AC-4・AC-7：送る直前の確かめの判断", () => {
    it("#391 変異 T12 AC-4・AC-7: 送る直前の確かめが待たせ、その待ちが retry で解けた直後に呼び出し元の信号が中断されたら、確かめ直さず・送らずに、取り消しの形で決着する", async () => {
      const world = scriptedAdapter(["original"]);
      const holding = holdingPolicy(1);
      const checks: ReadFailureRequest[] = [];
      const waits: ReturnType<typeof deferred<Decision>>[] = [];
      disposers.push(
        setReadFailurePolicy(holding.policy, {
          beforeResend: (request) => {
            checks.push(request);
            if (checks.length > 1) return undefined;
            const wait = deferred<Decision>();
            waits.push(wait);
            return wait.promise;
          },
        }),
      );
      const controller = new AbortController();
      const request = trackSettled(
        apiClient.get(PATH, {
          adapter: world.adapter,
          signal: controller.signal,
        }),
      );
      await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
      holding.decide(0, "retry");
      await vi.waitFor(() => expect(checks).toHaveLength(1));
      waits[0]?.resolve("retry");
      controller.abort();
      expect(plainOutcome(await request.done)).toEqual({
        state: "rejected",
        isError: false,
        error: CANCELED,
      });
      await afterLaterReadRoundTrip();
      expect(checks).toHaveLength(1);
      expect(world.sends).toHaveLength(1);
    });

    it.each([
      [
        "rejectOriginal",
        "元の失敗（元の状態・コード・文）",
        { state: "rejected", isError: false, error: ORIGINAL },
      ],
      [
        "cancel",
        "今までどおりの取り消しの形（状態 0・NETWORK_ERROR）",
        { state: "rejected", isError: false, error: CANCELED },
      ],
    ] as const)(
      "#391 変異 T13 AC-4・AC-7: 呼び出し元の信号は中断せず、登録も続いたまま、送る直前の確かめ自身が %s と答えたら、送り直しを送らず・確かめ直さずに、%sで決着する",
      async (decision, _form, expected) => {
        const world = scriptedAdapter(["original"]);
        const holding = holdingPolicy(1);
        const checks: ReadFailureRequest[] = [];
        disposers.push(
          setReadFailurePolicy(holding.policy, {
            beforeResend: (request) => {
              checks.push(request);
              return checks.length === 1
                ? Promise.resolve(decision)
                : undefined;
            },
          }),
        );
        const controller = new AbortController();
        const request = trackSettled(
          apiClient.get(PATH, {
            adapter: world.adapter,
            signal: controller.signal,
          }),
        );
        await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
        holding.decide(0, "retry");
        await vi.waitFor(() => expect(checks).toHaveLength(1));
        await afterLaterReadRoundTrip();
        expect(plainOutcome(request.current())).toEqual(expected);
        expect(checks).toHaveLength(1);
        expect(world.sends).toHaveLength(1);
        expect(controller.signal.aborted).toBe(false);
      },
    );
  });

  describe("#391 変異 T14・T15 AC-1〜AC-3：送り直しの確かめに渡すもの", () => {
    it("#391 変異 T14 AC-3: 送り直しも失敗して待たされ、もう一度送り直すとき、送る直前の確かめは、送り直しの1回ごとに1回だけ（その回の自前の信号で）行い、前の送り直しの確かめを重ねない", async () => {
      const world = scriptedAdapter(["original", "network", "ok"]);
      const holding = holdingPolicy();
      const checks: (AbortSignal | undefined)[] = [];
      disposers.push(
        setReadFailurePolicy(holding.policy, {
          beforeResend: (request) => {
            checks.push(request.signal);
            return undefined;
          },
        }),
      );
      const request = trackSettled(
        apiClient.get(PATH, { adapter: world.adapter }),
      );
      await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
      holding.decide(0, "retry");
      await vi.waitFor(() => expect(holding.requests).toHaveLength(2));
      holding.decide(1, "retry");
      expect(plainOutcome(await request.done)).toEqual({
        state: "resolved",
        data: { value: "[UNIT_TEST]391送り直し3" },
      });
      expect(world.sends).toHaveLength(3);
      expect(checks).toHaveLength(2);
      expect(checks[0]).toBeInstanceOf(AbortSignal);
      expect(checks[1]).toBeInstanceOf(AbortSignal);
      expect(checks[0]).toBe(world.sends[1]?.signal);
      expect(checks[1]).toBe(world.sends[2]?.signal);
      expect(checks[1]).not.toBe(checks[0]);
    });

    it.each([
      ["要求の設定のまま（method あり）", false],
      ["method の無い設定（axios の既定は GET）", true],
    ] as const)(
      "#391 変異 T15 AC-1・AC-2・AC-3: GET の通信の失敗が%sのとき、方針・送った後の見張り・送る直前の確かめに、method: get と url を渡す。見張りには呼び出し元の信号を、確かめには送り直しの自前の信号を渡し、確かめが待っている間の中断で、その信号も中断される",
      async (_label, omitMethod) => {
        let calls = 0;
        const adapter = async (config: InternalAxiosRequestConfig) => {
          calls += 1;
          const failed = { ...config };
          if (omitMethod) delete failed.method;
          throw new AxiosError("Network Error", AxiosError.ERR_NETWORK, failed);
        };
        const holding = holdingPolicy();
        const watched: ReadFailureRequest[] = [];
        const checked: ReadFailureRequest[] = [];
        const waiting = deferred<Decision>();
        disposers.push(
          setReadFailurePolicy(holding.policy, {
            watchResend: (request) => {
              watched.push(request);
              return () => undefined;
            },
            beforeResend: (request) => {
              checked.push(request);
              return waiting.promise;
            },
          }),
        );
        const controller = new AbortController();
        const request = trackSettled(
          apiClient.get(PATH, { adapter, signal: controller.signal }),
        );
        await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
        expect(holding.requests[0]).toMatchObject({
          method: expect.stringMatching(/^get$/i),
          url: PATH,
        });
        expect(holding.requests[0]?.signal).toBe(controller.signal);
        holding.decide(0, "retry");
        await vi.waitFor(() => expect(checked).toHaveLength(1));
        expect(watched).toHaveLength(1);
        expect(watched[0]).toMatchObject({
          method: expect.stringMatching(/^get$/i),
          url: PATH,
        });
        expect(watched[0]?.signal).toBe(controller.signal);
        const check = checked[0];
        expect(check).toMatchObject({
          method: expect.stringMatching(/^get$/i),
          url: PATH,
        });
        expect(check?.signal).toBeInstanceOf(AbortSignal);
        expect(check?.signal).not.toBe(controller.signal);
        expect(check?.signal?.aborted).toBe(false);
        controller.abort();
        expect(plainOutcome(await request.done)).toEqual({
          state: "rejected",
          isError: false,
          error: CANCELED,
        });
        expect(check?.signal?.aborted).toBe(true);
        expect(calls).toBe(1);
        waiting.resolve("cancel");
      },
    );
  });

  describe("#391 変異 T16〜T19 AC-7・AC-8：送り直しの取りやめと後始末", () => {
    it("#391 変異 T16 AC-7・AC-8: 送った後の見張りを付ける呼び出しの中で（同期で）取りやめが届いたら（2回重なっても）、送り直しの要求の処理へ進まず、元の失敗で1回だけ決着し、返された見張りの解除をその場で1回呼ぶ。未処理の拒否を作らない", async () => {
      const world = scriptedAdapter(["original"]);
      const holding = holdingPolicy();
      const unwatch = vi.fn();
      disposers.push(
        setReadFailurePolicy(holding.policy, {
          watchResend: (_request, withdraw) => {
            withdraw();
            withdraw();
            return unwatch;
          },
        }),
      );
      const request = trackSettled(
        apiClient.get(PATH, { adapter: world.adapter }),
      );
      await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
      const resend = interceptResend({ stall: false });
      holding.decide(0, "retry");
      expect(plainOutcome(await request.done)).toEqual({
        state: "rejected",
        isError: false,
        error: ORIGINAL,
      });
      expect(unwatch).toHaveBeenCalledTimes(1);
      await afterLaterReadRoundTrip();
      expect(unwatch).toHaveBeenCalledTimes(1);
      expect(resend.reached()).toBe(0);
      expect(world.sends).toHaveLength(1);
      expect(unhandled).toEqual([]);
    });

    it.each([
      ["送り直しの成功", ["original", "ok"], "none", "resolved"],
      [
        "送り直しの失敗（待たせない 404）",
        ["original", "notFound"],
        "none",
        "rejected",
      ],
      [
        "送り直しの最中の呼び出し元の中断",
        ["original", "stall"],
        "abort",
        "rejected",
      ],
      [
        "送り直しの最中の方針の解除",
        ["original", "stall"],
        "dispose",
        "rejected",
      ],
    ] as [string, Step[], "none" | "abort" | "dispose", string][])(
      "#391 変異 T17 AC-8: 呼び出し元の信号と見張りを付けた送り直しが%sで終わったら、呼び出し元の信号の聞き手を外し、返された見張りの解除を1回呼ぶ",
      async (_label, steps, interrupt, settledAs) => {
        const world = scriptedAdapter([...steps]);
        const holding = holdingPolicy(1);
        const unwatch = vi.fn();
        const dispose = setReadFailurePolicy(holding.policy, {
          watchResend: () => unwatch,
        });
        disposers.push(dispose);
        const controller = new AbortController();
        const caller = trackAbortListeners(controller.signal);
        const request = trackSettled(
          apiClient.get(PATH, {
            adapter: world.adapter,
            signal: controller.signal,
          }),
        );
        await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
        holding.decide(0, "retry");
        await vi.waitFor(() => expect(world.sends).toHaveLength(2));
        if (interrupt === "abort") controller.abort();
        if (interrupt === "dispose") dispose();
        expect((await request.done).state).toBe(settledAs);
        expect(caller.active()).toBe(0);
        expect(unwatch).toHaveBeenCalledTimes(1);
      },
    );

    it("#391 変異 T18 AC-8: 送り直しが成功で決着した後に、遅れて取りやめの知らせが届いても、決着は変わらず、送り直しの自前の信号を後から中断せず、未処理の拒否も作らない", async () => {
      const world = scriptedAdapter(["original", "ok"]);
      const holding = holdingPolicy(1);
      const late: (() => void)[] = [];
      disposers.push(
        setReadFailurePolicy(holding.policy, {
          watchResend: (_request, withdraw) => {
            late.push(withdraw);
            return () => undefined;
          },
        }),
      );
      const request = trackSettled(
        apiClient.get(PATH, { adapter: world.adapter }),
      );
      await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
      holding.decide(0, "retry");
      const resolved = {
        state: "resolved",
        data: { value: "[UNIT_TEST]391送り直し2" },
      };
      expect(plainOutcome(await request.done)).toEqual(resolved);
      expect(late).toHaveLength(1);
      late[0]?.();
      await afterLaterReadRoundTrip();
      expect(world.sends[1]?.signal?.aborted).toBe(false);
      expect(plainOutcome(request.current())).toEqual(resolved);
      expect(unhandled).toEqual([]);
    });

    it.each([
      ["解除", (dispose: () => void) => dispose()],
      [
        "差し替え",
        () => {
          disposers.push(setReadFailurePolicy(() => undefined));
        },
      ],
    ])(
      "#391 変異 T19 AC-8: 方針が retry と答えた直後（送り直しの処理を始める前）に方針の登録が%sされたら、送り直しの要求の処理（要求のインターセプター）へ進まず、元の失敗で決着する",
      async (_label, end) => {
        const world = scriptedAdapter(["original", "ok"]);
        const holding = holdingPolicy();
        const dispose = register(holding.policy);
        const request = trackSettled(
          apiClient.get(PATH, { adapter: world.adapter }),
        );
        await vi.waitFor(() => expect(holding.requests).toHaveLength(1));
        const resend = interceptResend({ stall: true });
        // 判断（retry）を先に決め、同じ同期の処理の中で登録を終わらせる：判断と登録の終わりの競争は、先に決まった判断（retry）が勝ち、
        // 送り直しの処理は、登録が終わった後に始まる（送り直しの処理を始める前に登録が終わった場面）
        holding.decide(0, "retry");
        end(dispose);
        await afterLaterReadRoundTrip();
        expect(plainOutcome(request.current())).toEqual({
          state: "rejected",
          isError: false,
          error: ORIGINAL,
        });
        expect(resend.reached()).toBe(0);
        expect(world.sends).toHaveLength(1);
      },
    );
  });
});
