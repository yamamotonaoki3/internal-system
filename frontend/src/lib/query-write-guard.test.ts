import { QueryClient, onlineManager } from "@tanstack/react-query";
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
  findQueryWriteBlock,
  setQueryDataUnlessBlocked,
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
