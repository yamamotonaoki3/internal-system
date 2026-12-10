import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
  type QueryKey,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import type { ApiError } from "../services/api-client";
import { deferred } from "../test/search-handlers";
import {
  discardDataOfFailedQuery,
  discardOnReadFailure,
  findQueryWriteBlock,
  setQueryDataUnlessBlocked,
  trackReadGeneration,
  useDisplayReadError,
  type QueryWriteBlock,
} from "./query-write-guard";

const KEY = ["testuser_431", "query"] as const;
const ALLOW_FETCHING = { blockWhileFetching: false };
const BLOCK_FETCHING = { blockWhileFetching: true };
const INITIAL = { value: "[UNIT_TEST]最初の値" };
const NEXT = { value: "[UNIT_TEST]操作の結果" };
const apiError = (status: number): ApiError => ({
  status,
  code: "TEST_ERROR",
  message: "[UNIT_TEST]取得に失敗",
});

describe("#505 レビュー2回目・3: 取得失敗と破棄を同時に通知する", () => {
  it("取得が始まった後は、旧データのある成功状態を通知しない", async () => {
    const sibling = [...KEY, "別の問い合わせ"];
    client.setQueryData(sibling, NEXT);
    client.setQueryData(KEY, INITIAL);
    const failure = apiError(500);
    const query = client.getQueryCache().find({ queryKey: KEY });
    const notices: { status: string; data: unknown }[] = [];
    let started = false;
    const capture = client.getQueryCache().subscribe((event) => {
      if (started && event.type === "updated" && event.query === query) {
        const { status, data } = event.query.state;
        notices.push({ status, data });
      }
    });
    try {
      const pending = client.fetchQuery({
        queryKey: KEY,
        retry: false,
        queryFn: ({ signal }) =>
          discardOnReadFailure(
            client,
            KEY,
            signal,
            async () => {
              started = true;
              throw failure;
            },
            true,
          ),
      });
      await expect(pending).rejects.toBeDefined();
      expect(notices).toEqual([{ status: "error", data: undefined }]);
      expect(client.getQueryState(KEY)).toMatchObject({
        error: failure,
        status: "error",
        fetchStatus: "idle",
        errorUpdateCount: 1,
        fetchFailureCount: 1,
      });
      expect(client.getQueryData(sibling)).toEqual(NEXT);
    } finally {
      capture();
    }
  });

  it("接頭辞が同じ別の問い合わせのデータとエラーを保つ", async () => {
    const sibling = [...KEY, "別の問い合わせ"];
    client.setQueryData(sibling, NEXT);
    const failure = apiError(500);
    await expect(
      client.fetchQuery({
        queryKey: sibling,
        queryFn: () => Promise.reject(failure),
      }),
    ).rejects.toBe(failure);
    const first = client.getQueryState(sibling);
    const before = trackReadGeneration(client, KEY);
    expect(before()).toBe(false);
    client.setQueryData(KEY, INITIAL);
    const same = trackReadGeneration(client, KEY);
    await failFetch(failure);
    expect(discardDataOfFailedQuery(client, KEY)).toBe(true);
    expect(client.getQueryData(KEY)).toBeUndefined();
    expect(client.getQueryState(sibling)).toBe(first);
    expect(same()).toBe(false);
  });

  it("問い合わせを作り直した後は、読み足しを以前と同じ世代としない", () => {
    client.setQueryData(KEY, INITIAL);
    const isSame = trackReadGeneration(client, KEY);
    expect(isSame()).toBe(true);
    client.removeQueries({ queryKey: KEY, exact: true });
    client.setQueryData(KEY, NEXT);
    expect(isSame()).toBe(false);
  });

  it("中止した取得に遅れて届く失敗で、その後の成功を消さない", async () => {
    const request = deferred();
    const caught = deferred();
    const failure = apiError(500);
    const pending = client.fetchQuery({
      queryKey: KEY,
      retry: false,
      queryFn: ({ signal }) =>
        discardOnReadFailure(
          client,
          KEY,
          signal,
          async () => {
            await request.promise;
            throw failure;
          },
          true,
        ).finally(caught.release),
    });
    const cancelled = expect(pending).rejects.toBeDefined();
    await client.cancelQueries({ queryKey: KEY, exact: true });
    await cancelled;
    client.setQueryData(KEY, NEXT);
    const success = client.getQueryState(KEY);
    request.release();
    await caught.promise;
    expect(client.getQueryState(KEY)).toBe(success);
  });

  it("同じキーで作り直した問い合わせを古い取得の失敗で消さない", async () => {
    client.setQueryData(KEY, INITIAL);
    const previous = client
      .getQueryCache()
      .find<unknown, unknown>({ queryKey: KEY, exact: true });
    if (previous === undefined) throw new Error("以前の問い合わせがありません");
    const request = deferred();
    const failure = apiError(500);
    const signal = new AbortController().signal;
    const pending = discardOnReadFailure(
      client,
      KEY,
      signal,
      async () => {
        await request.promise;
        throw failure;
      },
      true,
    );
    const failed = expect(pending).rejects.toBe(failure);
    client.removeQueries({ queryKey: KEY, exact: true });
    client.setQueryData(KEY, NEXT);
    const success = client.getQueryState(KEY);
    try {
      expect(
        discardDataOfFailedQuery(client, KEY, {
          query: previous,
          error: failure,
          signal,
        }),
      ).toBe(false);
    } finally {
      request.release();
      await failed;
    }
    expect(client.getQueryState(KEY)).toBe(success);
  });

  it("破棄の対象がない場合も取得エラーを呼び出し元へ返す", async () => {
    const failure = apiError(500);
    await expect(
      discardOnReadFailure(
        client,
        KEY,
        new AbortController().signal,
        () => Promise.reject(failure),
        true,
      ),
    ).rejects.toBe(failure);
    expect(client.getQueryState(KEY)).toBeUndefined();
  });

  it("データを破棄する対象を切り替えると、新しい問い合わせの失敗だけを伝える", async () => {
    const sibling = [...KEY, "別の問い合わせ"];
    const observe = renderHook<unknown, { key: QueryKey }>(
      ({ key }) => useDisplayReadError(key, null),
      {
        initialProps: { key: KEY },
        wrapper: ({ children }: PropsWithChildren) =>
          createElement(QueryClientProvider, { client }, children),
      },
    );
    const failure = apiError(500);
    await act(async () => {
      client.setQueryData(sibling, NEXT);
      await expect(
        client.fetchQuery({
          queryKey: sibling,
          queryFn: () => Promise.reject(failure),
        }),
      ).rejects.toBe(failure);
      discardDataOfFailedQuery(client, sibling);
    });
    observe.rerender({ key: KEY });
    expect(observe.result.current).toBeNull();

    client.setQueryData(KEY, INITIAL);
    observe.rerender({ key: KEY });
    await act(async () => {
      await failFetch(failure);
      discardDataOfFailedQuery(client, KEY);
    });
    expect(observe.result.current).toBe(failure);
    await act(async () => {
      client.removeQueries({ queryKey: KEY, exact: true });
      client.setQueryData(KEY, NEXT);
    });
    expect(observe.result.current).toBeNull();

    observe.rerender({ key: sibling });
    expect(observe.result.current).toBe(failure);
    const retry = deferred();
    let recovery: Promise<typeof NEXT> | undefined;
    await act(async () => {
      recovery = client.fetchQuery({
        queryKey: sibling,
        queryFn: async () => {
          await retry.promise;
          return NEXT;
        },
      });
    });
    try {
      expect(observe.result.current).toBe(failure);
    } finally {
      await act(async () => {
        retry.release();
        await recovery;
      });
    }
    expect(observe.result.current).toBeNull();
  });

  it("確定済みの失敗でデータを捨てた後は、破棄し直しても通知しない", async () => {
    const failure = apiError(500);
    client.setQueryData(KEY, INITIAL);
    await failFetch(failure);
    discardDataOfFailedQuery(client, KEY);
    const capture = vi.fn();
    const stop = client.getQueryCache().subscribe(capture);
    try {
      expect(discardDataOfFailedQuery(client, KEY)).toBe(true);
      expect(capture).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
});

it("#505 レビュー2回目・4: 再試行する問い合わせは失敗の途中でデータを捨てず、次の試行が成功する", async () => {
  client.setQueryData(KEY, INITIAL);
  const read = vi
    .fn()
    .mockRejectedValueOnce(apiError(500))
    .mockImplementationOnce(() => {
      expect(client.getQueryData(KEY)).toEqual(INITIAL);
      return Promise.resolve(NEXT);
    });
  await expect(
    client.fetchQuery({
      queryKey: KEY,
      retry: 1,
      retryDelay: 0,
      queryFn: ({ signal }) =>
        discardOnReadFailure(client, KEY, signal, read, true),
    }),
  ).resolves.toBe(NEXT);
  expect(read).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(KEY)).toEqual(NEXT);
});

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => client.clear());

describe("#505 C-240-2: 失敗した問い合わせのデータの消去", () => {
  it("エラーと状態を保ったまま、取得済みのデータを捨てる", async () => {
    client.setQueryData(KEY, INITIAL);
    const error = apiError(500);
    await failFetch(error);
    const before = client.getQueryState(KEY);

    expect(discardDataOfFailedQuery(client, KEY)).toBe(true);
    expect(client.getQueryState(KEY)).toEqual({
      ...before,
      data: undefined,
      dataUpdatedAt: 0,
    });
    expect(client.getQueryState(KEY)?.error).toBe(error);
    expect(findQueryWriteBlock(client, KEY, ALLOW_FETCHING)).toEqual({
      reason: "error",
      error,
    });
  });

  it.each(["missing", "pending", "success"] as const)(
    "%s の問い合わせを変えない",
    (status) => {
      if (status === "success") client.setQueryData(KEY, INITIAL);
      if (status === "pending")
        client.getQueryCache().build(client, { queryKey: KEY });
      const before = client.getQueryState(KEY);

      expect(discardDataOfFailedQuery(client, KEY)).toBe(false);
      expect(client.getQueryState(KEY)).toBe(before);
    },
  );
});

async function failFetch(error: unknown) {
  await expect(
    client.fetchQuery({
      queryKey: KEY,
      queryFn: () => Promise.reject(error),
    }),
  ).rejects.toBe(error);
}

function startFetch() {
  const response = deferred();
  const request = client.fetchQuery({
    queryKey: KEY,
    queryFn: async () => {
      await response.promise;
      return NEXT;
    },
  });
  return async () => {
    response.release();
    await request;
  };
}

describe("#431 問い合わせへの手書きの判定", () => {
  it("#431 AC-1・AC-4: 問い合わせが無い場合は更新関数を呼ばず、問い合わせも作らない", () => {
    const update = vi.fn(() => NEXT);
    expect(findQueryWriteBlock(client, KEY, ALLOW_FETCHING)).toEqual({
      reason: "missing",
    });
    expect(
      setQueryDataUnlessBlocked(client, KEY, update, ALLOW_FETCHING),
    ).toEqual({ reason: "missing" });
    expect(update).not.toHaveBeenCalled();
    expect(client.getQueryState(KEY)).toBeUndefined();
  });

  it.each([
    ["404", apiError(404)],
    ["401", apiError(401)],
    ["403", apiError(403)],
    ["500", apiError(500)],
    ["通信の失敗", new Error("[UNIT_TEST]通信に失敗")],
  ])(
    "#431 AC-1: %s のエラーと取得済みのデータを保持する",
    async (_label, error) => {
      client.setQueryData(KEY, INITIAL);
      await failFetch(error);
      const before = client.getQueryState(KEY);
      expect(before).toMatchObject({ status: "error", data: INITIAL });
      const update = vi.fn(() => NEXT);
      const block = setQueryDataUnlessBlocked(
        client,
        KEY,
        update,
        ALLOW_FETCHING,
      );
      expect(block).toEqual({ reason: "error", error });
      expect(block?.reason === "error" && block.error).toBe(error);
      expect(update).not.toHaveBeenCalled();
      expect(client.getQueryState(KEY)).toBe(before);
    },
  );

  it.each([false, true])(
    "#431 AC-1: 取り直し中も元のエラーを優先する（取得中の抑止 %s）",
    async (blockWhileFetching) => {
      client.setQueryData(KEY, INITIAL);
      const error = apiError(404);
      await failFetch(error);
      const finish = startFetch();
      try {
        expect(client.getQueryState(KEY)).toMatchObject({
          status: "error",
          fetchStatus: "fetching",
        });
        const update = vi.fn(() => NEXT);
        expect(
          setQueryDataUnlessBlocked(client, KEY, update, {
            blockWhileFetching,
          }),
        ).toEqual({ reason: "error", error });
        expect(update).not.toHaveBeenCalled();
      } finally {
        await finish();
      }
    },
  );

  it("#431 AC-3・AC-4: 成功して待機中なら呼び出しの中で更新する", () => {
    client.setQueryData(KEY, INITIAL);
    const update = vi.fn(() => NEXT);
    expect(findQueryWriteBlock(client, KEY, BLOCK_FETCHING)).toBeNull();
    const result = setQueryDataUnlessBlocked(
      client,
      KEY,
      update,
      BLOCK_FETCHING,
    );
    expectTypeOf(result).toEqualTypeOf<QueryWriteBlock | null>();
    expect(update).toHaveBeenCalledExactlyOnceWith(INITIAL);
    expect(client.getQueryState(KEY)).toMatchObject({
      status: "success",
      data: NEXT,
    });
    expect(result).toBeNull();
  });

  it("#431 AC-4: 正常な取得中は指定したときだけ書き込みを止める", async () => {
    client.setQueryData(KEY, INITIAL);
    const finish = startFetch();
    try {
      expect(client.getQueryState(KEY)).toMatchObject({
        status: "success",
        fetchStatus: "fetching",
      });
      const update = vi.fn(() => NEXT);
      expect(
        setQueryDataUnlessBlocked(client, KEY, update, BLOCK_FETCHING),
      ).toEqual({ reason: "fetching" });
      expect(update).not.toHaveBeenCalled();
      expect(client.getQueryData(KEY)).toBe(INITIAL);
      expect(
        setQueryDataUnlessBlocked(client, KEY, update, ALLOW_FETCHING),
      ).toBeNull();
      expect(update).toHaveBeenCalledExactlyOnceWith(INITIAL);
      expect(client.getQueryData(KEY)).toEqual(NEXT);
    } finally {
      await finish();
    }
  });

  it("#431 AC-4: 通信の再開を待つ取得も、待機中と区別して止める", async () => {
    client.setQueryData(KEY, INITIAL);
    onlineManager.setOnline(false);
    client.mount();
    const finish = startFetch();
    try {
      expect(client.getQueryState(KEY)?.fetchStatus).toBe("paused");
      expect(findQueryWriteBlock(client, KEY, BLOCK_FETCHING)).toEqual({
        reason: "fetching",
      });
    } finally {
      onlineManager.setOnline(true);
      client.unmount();
      await finish();
    }
  });

  it("#431 AC-3: 状態だけがある場合は更新関数に委ね、undefined なら書かない", () => {
    client.getQueryCache().build(client, { queryKey: KEY });
    const before = client.getQueryState(KEY);
    expect(before).toMatchObject({ status: "pending", data: undefined });
    const update = vi.fn(() => undefined);
    expect(
      setQueryDataUnlessBlocked(client, KEY, update, ALLOW_FETCHING),
    ).toBeNull();
    expect(update).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(client.getQueryState(KEY)).toBe(before);
  });
});
