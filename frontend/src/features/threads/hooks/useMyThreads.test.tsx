import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { caseId, caseRoomId, caseSummary } from "../../../test/case-handlers";
import { server } from "../../../test/server";
import { newClient } from "../../../test/thread-harness";
import { respondMyThreads, threadItem } from "../../../test/thread-handlers";
import { authKeys } from "../../auth";
import { installCaseAccessLossMonitor } from "../../cases";
import { threadKeys } from "../api/query-keys";
import { useMyThreads } from "./useMyThreads";

function setup(client = newClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { ...renderHook(() => useMyThreads(), { wrapper }), client };
}

it.each([false, true])(
  "#505 C-240-2: 一覧取得の 500 はキャッシュを捨てる。続きの取得だけなら残す（%s）",
  async (nextPage) => {
    const world = respondMyThreads([threadItem(1), threadItem(2)], {
      pageSize: 1,
    });
    const { client, result } = setup();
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

it.each([false, true])(
  "#505 レビュー4: 500 の後に案件の行が消えても、同じセッションでだけ資格を確かめる（再ログイン: %s）",
  async (newSession) => {
    const target = caseId(505);
    const regular = threadItem(3);
    const world = respondMyThreads(
      [1, 2]
        .map((id) =>
          threadItem(id, {
            caseId: target,
            room: {
              kind: "channel",
              id: caseRoomId(505),
              name: "[UNIT_TEST_505]案件の部屋",
            },
          }),
        )
        .concat(regular),
    );
    const client = newClient();
    const stop = installCaseAccessLossMonitor(client);
    let checks = 0;
    server.use(
      http.get(`/api/cases/${target}`, () => {
        checks += 1;
        return HttpResponse.json(caseSummary(505));
      }),
    );
    try {
      const { result } = setup(client);
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      world.failList = { status: 500, times: 1 };
      const refresh = () =>
        client.refetchQueries({ queryKey: threadKeys.list });
      await act(refresh);
      expect(client.getQueryData(threadKeys.list)).toBeUndefined();
      expect(checks).toBe(0);
      if (newSession) {
        // 同じ ID の再ログインでも、前の失敗で覚えた行を比較に使わない。
        const session = client.getQueryData(authKeys.session);
        client.removeQueries({ queryKey: authKeys.session, exact: true });
        client.setQueryData(authKeys.session, session);
      }
      server.use(
        http.get("/api/me/threads", () =>
          HttpResponse.json({ items: [regular], nextCursor: null }),
        ),
      );
      await act(refresh);
      if (!newSession) await waitFor(() => expect(checks).toBe(1));
      await act(refresh);
      expect(checks).toBe(newSession ? 0 : 1);
    } finally {
      stop();
    }
  },
);

it("#505 レビュー6: 続きがある場合も一覧の取得は 5 ページまで", async () => {
  const world = respondMyThreads(
    Array.from({ length: 6 }, (_, n) => threadItem(n + 1)),
    { pageSize: 1 },
  );
  const { result } = setup();
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
  for (let page = 2; page <= 5; page += 1) {
    expect(result.current.hasNextPage).toBe(true);
    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(page));
  }
  expect(result.current.hasNextPage).toBe(false);
  expect(world.listRequests).toHaveLength(5);
});
