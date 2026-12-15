// #506 AC-2（C-240 の 5）：S-39 で対象を失ったときに、何を止めて何を捨て、何を残すか。
// 守りは差し替え、API は MSW の架空の応答だけを使う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminChannel,
  adminChannelId,
  adminChannelName,
  respondAdminChannel,
} from "../../../test/channel-admin-handlers";
import { SHELL_USER } from "../../../test/app-shell-harness";
import { channelKeys } from "../api/query-keys";
import { useChannelManageTargets } from "./useChannelManageTargets";

const access = vi.hoisted(() => ({
  userId: "",
  signal: undefined as unknown as AbortSignal,
  onForbidden: vi.fn(),
  recheck: vi.fn(),
}));
vi.mock(import("../../management-access"), async (importOriginal) => ({
  ...(await importOriginal()),
  useManagementAccess: () => access as never,
}));

const GONE = "このチャンネルを管理できなくなったため、閉じました";
const OTHER_USER = "01JTEST506OTHERUSER00000001";

let screenAccess: AbortController;
beforeEach(() => {
  screenAccess = new AbortController();
  access.userId = SHELL_USER.id;
  access.signal = screenAccess.signal;
  access.recheck.mockReset();
  access.recheck.mockResolvedValue({ kind: "kept" });
  respondAdminChannel(() =>
    HttpResponse.json(
      { code: "NOT_FOUND", message: "[UNIT_TEST_506]なし" },
      { status: 404 },
    ),
  );
});

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const refetch = vi.fn(() => Promise.resolve());
  const list = {
    data: undefined,
    isSuccess: false,
    isFetching: false,
    isPlaceholderData: false,
    dataUpdatedAt: 0,
    refetch,
  };
  const view = renderHook(() => useChannelManageTargets(list as never), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  /** その対象が 404 と分かった（最新の内容の読み込みで確定させる） */
  const lose = async (n: number) => {
    await act(async () => {
      await view.result.current
        .loadLatest(adminChannelId(n))
        .catch(() => undefined);
    });
    await waitFor(() => expect(refetch).toHaveBeenCalled());
  };
  return { client, refetch, lose, ...view };
}

const listData = (...numbers: number[]) => ({
  pages: [{ items: numbers.map((n) => adminChannel(n)), nextCursor: null }],
  pageParams: [undefined],
});
const ids = (data: unknown) =>
  (data as ReturnType<typeof listData> | undefined)?.pages.flatMap((page) =>
    page.items.map(({ id }) => id),
  );

describe("#506 AC-2 useChannelManageTargets の対象の喪失", () => {
  it("#506 AC-2: 失敗中の一覧は丸ごと捨て、ほかの利用者の一覧は残す", async () => {
    const { client, lose } = setup();
    const failed = channelKeys.admin(SHELL_USER.id, { state: "active" });
    const others = channelKeys.admin(OTHER_USER, { state: "all" });
    client.setQueryData(failed, listData(1, 2));
    client.setQueryData(others, listData(1, 2));
    await client
      .fetchQuery({
        queryKey: failed,
        queryFn: () => Promise.reject(new Error("[UNIT_TEST_506]失敗")),
        staleTime: 0,
      })
      .catch(() => undefined);
    await lose(1);
    expect(client.getQueryState(failed)).toBeUndefined();
    expect(ids(client.getQueryData(others))).toEqual([
      adminChannelId(1),
      adminChannelId(2),
    ]);
  });

  it("#506 AC-2: この画面から送った、失った対象の書き込みだけを除く", async () => {
    const { client, result, lose } = setup();
    const build = (meta: Record<string, unknown>) =>
      client.getMutationCache().build(client, { meta });
    build(result.current.metaFor(adminChannelId(1)));
    const other = build(result.current.metaFor(adminChannelId(2)));
    const elsewhere = build({ channelId: adminChannelId(1) });
    const plain = client.getMutationCache().build(client, {});
    await lose(1);
    expect(client.getMutationCache().getAll()).toEqual([
      other,
      elsewhere,
      plain,
    ]);
  });

  it("#506 AC-2: 別の対象を失っても、開いている操作は閉じず、合図も止めない", async () => {
    const { result, lose } = setup();
    act(() => result.current.select(adminChannel(1), "archive"));
    await lose(2);
    expect(result.current.notice).toEqual({ text: GONE });
    expect(result.current.target?.channel.id).toBe(adminChannelId(1));
    expect(result.current.target?.signal.aborted).toBe(false);
  });

  it("#506 AC-2: 同じ対象の操作は同じ合図を使い、画面全体の喪失で止まる", () => {
    const { result } = setup();
    const signal = result.current.signalFor(adminChannelId(1));
    expect(result.current.signalFor(adminChannelId(1))).toBe(signal);
    screenAccess.abort();
    expect(signal.aborted).toBe(true);
  });

  it("#506 AC-3: 閉じたら対象を外し、一覧を取り直す", () => {
    const { result, refetch } = setup();
    act(() => result.current.select(adminChannel(1), "archive"));
    act(() => result.current.close());
    expect(result.current.target).toBeNull();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("#506 AC-3: 完了したら対象を外して名前入りの文を出し、次の操作で文を消す", () => {
    const { result } = setup();
    act(() => result.current.select(adminChannel(1), "archive"));
    const operated = result.current.target!;
    act(() => result.current.archived(operated));
    expect(result.current.target).toBeNull();
    expect(result.current.notice?.text).toContain(adminChannelName(1));
    act(() => result.current.select(adminChannel(2), "archive"));
    expect(result.current.notice).toBeNull();
  });

  it("#506 AC-2: 対象を失ったら、待っている確かめを捨てて詳細をキャッシュに入れず、別の対象の確かめは続ける", async () => {
    const releases = new Map<string, () => void>();
    const checks = respondAdminChannel(async (id) => {
      // 対象ごとの最初の取得（確かめ）は応答を保留し、後の取得（最新の読み込み）は 404
      if (releases.has(id))
        return HttpResponse.json(
          { code: "NOT_FOUND", message: "[UNIT_TEST_506]なし" },
          { status: 404 },
        );
      await new Promise<void>((resolve) => releases.set(id, resolve));
      return adminChannel(id === adminChannelId(1) ? 1 : 2);
    });
    const { client, result, lose } = setup();
    const cachedChecks: [unknown, unknown][] = [];
    client.getQueryCache().subscribe(({ query }) => {
      const [, kind, , channelId] = query.queryKey;
      if (kind === "admin-check" && query.state.data !== undefined)
        cachedChecks.push([channelId, query.state.data]);
    });
    act(() => {
      result.current.forbidden(adminChannelId(1));
      result.current.forbidden(adminChannelId(2));
    });
    await waitFor(() => expect(checks).toHaveLength(2));
    await lose(1);
    act(() => {
      for (const release of releases.values()) release();
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await waitFor(() => expect(cachedChecks.length).toBeGreaterThan(0));
    // 喪失した対象の分は一度も入らず、残る対象の分は資格の判定だけ
    expect(new Set(cachedChecks.map(([id]) => id))).toEqual(
      new Set([adminChannelId(2)]),
    );
    expect(cachedChecks.every(([, data]) => data === true)).toBe(true);
  });

  it("#506 AC-3: 画面の資格を失った後の拒否では、確かめを始めない", () => {
    const { result } = setup();
    screenAccess.abort();
    act(() => result.current.forbidden(adminChannelId(1)));
    expect(access.recheck).not.toHaveBeenCalled();
  });
});
