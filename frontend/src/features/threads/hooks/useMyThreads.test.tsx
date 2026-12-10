import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { newClient } from "../../../test/thread-harness";
import { respondMyThreads, threadItem } from "../../../test/thread-handlers";
import { threadKeys } from "../api/query-keys";
import { useMyThreads } from "./useMyThreads";

it.each([false, true])(
  "#505 C-240-2: 一覧取得の 500 はキャッシュを捨てる。続きの取得だけなら残す（%s）",
  async (nextPage) => {
    const world = respondMyThreads([threadItem(1), threadItem(2)], {
      pageSize: 1,
    });
    const client = newClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useMyThreads(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const loaded = client.getQueryData(threadKeys.list);
    world.failList = { status: 500, times: 1 };
    await act(async () => {
      if (nextPage) await result.current.fetchNextPage();
      else await result.current.refetch();
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isFetchNextPageError).toBe(nextPage);
    expect(client.getQueryData(threadKeys.list)).toBe(
      nextPage ? loaded : undefined,
    );
  },
);
