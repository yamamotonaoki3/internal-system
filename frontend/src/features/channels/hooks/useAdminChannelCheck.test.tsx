// #506（F-29・F-30）：チャンネル管理の一覧の取得と、対象の確かめの境目。守りは差し替え、API は MSW の架空の応答だけを使う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminChannel,
  adminChannelId,
  deferred,
  respondAdminChannel,
  respondAdminChannels,
} from "../../../test/channel-admin-handlers";
import { SHELL_USER } from "../../../test/app-shell-harness";
import { server } from "../../../test/server";
import { authKeys } from "../../auth";
import { channelKeys } from "../api/query-keys";
import {
  isChannelManageMutationOf,
  useAdminChannelCheck,
  useMissingChannelWatch,
} from "./useAdminChannelCheck";
import { useAdminChannels } from "./useAdminChannels";

const access = vi.hoisted(() => ({
  userId: "",
  signal: new AbortController().signal,
  onForbidden: vi.fn(),
  recheck: vi.fn(),
}));
vi.mock(import("../../management-access"), async (importOriginal) => ({
  ...(await importOriginal()),
  useManagementAccess: () => access as never,
}));

beforeEach(() => {
  access.userId = SHELL_USER.id;
  access.onForbidden.mockReset();
  access.recheck.mockReset();
  access.recheck.mockResolvedValue({ kind: "kept" });
});

function hook<T, P = unknown>(callback: (props: P) => T, initialProps?: P) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return {
    client,
    ...renderHook(callback, { wrapper, initialProps }),
  };
}

const sessionOf = (id: string) => ({
  user: { ...SHELL_USER, id },
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
});
const failure = (status: number, code: string) =>
  HttpResponse.json({ code, message: "[UNIT_TEST_506]失敗" }, { status });
const page = (n: number) => ({ items: [adminChannel(n)], nextCursor: null });
const filter = (q: string) => ({ q, state: "all" }) as never;

describe("#506 AC-3 useAdminChannels", () => {
  it("#506 AC-3: セッションを取得し、利用者が分かるまで一覧を取得しない", async () => {
    const gate = deferred();
    server.use(
      http.get("/api/auth/session", async () => {
        await gate.promise;
        return HttpResponse.json(sessionOf(SHELL_USER.id));
      }),
    );
    const calls = respondAdminChannels(() => page(1));
    const { result } = hook(() => useAdminChannels(filter("")));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(calls).toHaveLength(0);
    gate.release();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls).toHaveLength(1);
  });

  it("#506 AC-3: 絞り込みを変える間は前の一覧を見せ、利用者が替わったら見せない", async () => {
    server.use(
      http.get("/api/auth/session", () =>
        HttpResponse.json(sessionOf(SHELL_USER.id)),
      ),
    );
    const gate = deferred();
    respondAdminChannels(async (_, call) => {
      if (call > 1) await gate.promise;
      return page(1);
    });
    const { result, rerender, client } = hook(
      (q: string) => useAdminChannels(filter(q)),
      "" as string,
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    rerender("a");
    expect(result.current.isPlaceholderData).toBe(true);
    act(() => {
      client.setQueryData(authKeys.session, sessionOf("01JTEST506OTHERUSER01"));
    });
    await waitFor(() => expect(result.current.data).toBeUndefined());
    gate.release();
  });
});

describe("#506 AC-3 useAdminChannelCheck", () => {
  const id = adminChannelId(1);

  it.each([
    ["取れる", () => adminChannel(1), "kept", 0],
    ["404", () => failure(404, "NOT_FOUND"), "gone", 0],
    ["403 FORBIDDEN", () => failure(403, "FORBIDDEN"), "unknown", 1],
    [
      "403 REAUTH_REQUIRED",
      () => failure(403, "REAUTH_REQUIRED"),
      "unknown",
      0,
    ],
    ["500", () => failure(500, "INTERNAL"), "unknown", 0],
  ])(
    "#506 AC-3: 1 件の取得が%sときの結果",
    async (_, respond, expected, forbidden) => {
      respondAdminChannel(respond);
      const { result, client } = hook(() => useAdminChannelCheck());
      let answer: unknown;
      await act(async () => {
        answer = await result.current.inspect(id);
      });
      expect(answer).toBe(expected);
      expect(access.onForbidden).toHaveBeenCalledTimes(forbidden);
      // 確かめの結果はキャッシュに残さない
      await waitFor(() =>
        expect(
          client.getQueryData(channelKeys.adminCheck(SHELL_USER.id, id)),
        ).toBeUndefined(),
      );
    },
  );

  it("#506 AC-3: 確かめの途中で捨てられたら unknown", async () => {
    const gate = deferred();
    respondAdminChannel(async () => {
      await gate.promise;
      return adminChannel(1);
    });
    const { result, client } = hook(() => useAdminChannelCheck());
    let answer: unknown;
    await act(async () => {
      const pending = result.current.inspect(id);
      await client.cancelQueries({
        queryKey: channelKeys.adminChecks(SHELL_USER.id),
      });
      answer = await pending;
    });
    expect(answer).toBe("unknown");
    gate.release();
  });

  it("#506 AC-3: 形の合わない 200 は「確かめられない」にして記録し、失敗を投げない", async () => {
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    server.use(
      http.get("/api/admin/channels/:channelId", () =>
        HttpResponse.json({ unexpected: true }),
      ),
    );
    const { result } = hook(() => useAdminChannelCheck());
    let answer: unknown;
    await act(async () => {
      answer = await result.current.inspect(id);
    });
    expect(answer).toBe("unknown");
    expect(report).toHaveBeenCalledTimes(1);
    expect(access.onForbidden).not.toHaveBeenCalled();
    report.mockRestore();
  });

  it("#506 AC-3: 資格が残らなければ、対象を確かめない", async () => {
    access.recheck.mockResolvedValue({ kind: "lost" });
    const calls = respondAdminChannel(() => failure(404, "NOT_FOUND"));
    const { result } = hook(() => useAdminChannelCheck());
    let lost: unknown;
    await act(async () => {
      lost = await result.current.isTargetLost(id);
    });
    expect(lost).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("#506 AC-3: 資格が残り、対象が 404 なら失ったと答える", async () => {
    respondAdminChannel(() => failure(404, "NOT_FOUND"));
    const { result } = hook(() => useAdminChannelCheck());
    let lost: unknown;
    await act(async () => {
      lost = await result.current.isTargetLost(id);
    });
    expect(lost).toBe(true);
  });

  it.each(["確かめ", "最新の内容の読み込み"])(
    "#506 AC-2: 画面を離れたら%sの通信を中止する",
    async (kind) => {
      const gate = deferred();
      const held: AbortSignal[] = [];
      server.use(
        http.get("/api/admin/channels/:channelId", async ({ request }) => {
          held.push(request.signal);
          await gate.promise;
          return failure(401, "UNAUTHENTICATED");
        }),
      );
      const { result, unmount } = hook(() => useAdminChannelCheck());
      const read =
        kind === "確かめ"
          ? result.current.inspect(id)
          : result.current.readLatest(id, () => undefined);
      const settled = read.catch(() => "rejected");
      await waitFor(() => expect(held).toHaveLength(1));
      unmount();
      expect(held[0].aborted).toBe(true);
      gate.release();
      await settled;
    },
  );

  it("#506 AC-2: 画面を離れた後は、確かめの通信を始めない", async () => {
    const calls = respondAdminChannel(() => failure(403, "FORBIDDEN"));
    const { result, unmount } = hook(() => useAdminChannelCheck());
    const { inspect } = result.current;
    unmount();
    expect(await inspect(id)).toBe("unknown");
    expect(calls).toHaveLength(0);
    expect(access.onForbidden).not.toHaveBeenCalled();
  });

  it("#506 AC-2: 書き込みの印は、この画面と利用者のものだけに当たる", () => {
    const { result } = hook(() => useAdminChannelCheck());
    const matches = isChannelManageMutationOf(SHELL_USER.id);
    const of = (meta?: Record<string, unknown>) =>
      matches({ options: { meta } } as never);
    expect(of(result.current.meta)).toBe(true);
    expect(of({ ...result.current.meta, userId: "other" })).toBe(false);
    expect(of({ userId: SHELL_USER.id })).toBe(false);
    expect(of(undefined)).toBe(false);
  });
});

describe("#506 AC-3 useMissingChannelWatch", () => {
  const settled = {
    isSuccess: true,
    isFetching: false,
    isPlaceholderData: false,
    dataUpdatedAt: 1,
  };
  const base = {
    list: settled,
    rowIds: ["a"],
    watchedIds: ["a", undefined, "b"] as (string | undefined)[],
  };

  function watch(initial: typeof base, result: "gone" | "kept" = "gone") {
    const inspect = vi.fn(() => Promise.resolve(result));
    const onGone = vi.fn();
    const rendered = hook(
      (props: typeof base) =>
        useMissingChannelWatch({ ...props, inspect, onGone }),
      initial,
    );
    return { inspect, onGone, ...rendered };
  }

  it.each([
    ["失敗している", { isSuccess: false }],
    ["取得中", { isFetching: true }],
    ["前の一覧を表示中", { isPlaceholderData: true }],
  ])("#506 AC-3: 一覧が%s間は確かめない", (_, state) => {
    const { inspect } = watch({ ...base, list: { ...settled, ...state } });
    expect(inspect).not.toHaveBeenCalled();
  });

  it("#506 AC-3: 行から消えた対象だけを、取り直しのたびに 1 回だけ確かめる", async () => {
    const { inspect, onGone, rerender } = watch(base);
    await waitFor(() => expect(onGone).toHaveBeenCalledWith("b"));
    expect(inspect.mock.calls).toEqual([["b"]]);
    rerender({ ...base });
    expect(inspect).toHaveBeenCalledTimes(1);
    rerender({ ...base, list: { ...settled, dataUpdatedAt: 2 } });
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  it("#506 AC-3: まだ管理できる対象は閉じない", async () => {
    const { inspect, onGone } = watch(base, "kept");
    await waitFor(() => expect(inspect).toHaveBeenCalled());
    await act(async () => {});
    expect(onGone).not.toHaveBeenCalled();
  });
});
