// #506 AC-1・AC-2：S-32 の範囲を失ったときの片付けと、403 の後の確かめの境目。守りは差し替え、API は MSW の架空の応答だけを使う。
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUnauthenticatedHandler } from "../../../services/api-client";
import { deferred } from "../../../test/channel-admin-handlers";
import { server } from "../../../test/server";
import { authKeys } from "../../auth";
import { profileKeys } from "../../profile";
import { channelFolderKeys } from "../api/query-keys";
import { useManageRange } from "./useManageRange";

const access = vi.hoisted(() => ({
  signal: undefined as unknown as AbortSignal,
  recheck: vi.fn(),
}));
vi.mock(import("../../management-access"), async (importOriginal) => ({
  ...(await importOriginal()),
  useManagementAccess: () => access as never,
}));

const ME = "01JTEST506RANGEUSER0000001";
const OTHER_USER = "01JTEST506RANGEUSER0000002";
const A = "01JTEST506RANGEDEPT0000001";
const B = "01JTEST506RANGEDEPT0000002";

const profile = (department: string | null, id = ME) => ({
  id,
  loginId: "testuser_506_range",
  displayName: "testuser_506_range",
  legalName: "testuser_506_range",
  avatarVersion: null,
  department:
    department === null ? null : { id: department, name: "[UNIT_TEST]部署" },
  jobTitle: null,
  email: "testuser_506@example.com",
  extension: null,
  status: { kind: "available", returnAt: null, message: null },
});

function respondProfile(answer: () => Response | Promise<Response>) {
  const reads = { count: 0 };
  server.use(
    http.get("/api/me/profile", () => {
      reads.count += 1;
      return answer();
    }),
  );
  return reads;
}

let controller: AbortController;
let reported: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  controller = new AbortController();
  access.signal = controller.signal;
  access.recheck.mockReset();
  access.recheck.mockResolvedValue({ kind: "kept" });
  reported = vi
    .spyOn(globalThis, "reportError")
    .mockImplementation(() => undefined);
});
afterEach(() => reported.mockRestore());

const manageA = channelFolderKeys.list(ME, A, "manage");
const manageB = channelFolderKeys.list(ME, B, "manage");

function setup() {
  const client = new QueryClient();
  const { result, unmount } = renderHook(() => useManageRange(ME), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const cached = (key: readonly unknown[]) =>
    client.getQueryData(key) !== undefined;
  const writes = () => client.getMutationCache().getAll().length;
  const write = (key: readonly unknown[] = channelFolderKeys.write(ME)) =>
    new MutationObserver(client, {
      mutationKey: key,
      mutationFn: () => Promise.resolve("ok"),
    }).mutate();
  return { client, result, unmount, cached, writes, write };
}

describe("#506 AC-2 useManageRange の片付け", () => {
  it("#506 AC-2: 範囲ごとの書き込みのキーは、利用者と範囲を持つ", () => {
    expect(channelFolderKeys.writeIn(ME, A)).toEqual([
      "channel-folder-write",
      ME,
      A,
    ]);
  });

  it("#506 AC-2: 管理できない範囲の、自分の管理のキャッシュだけを捨てる", () => {
    const { client, result, cached } = setup();
    const kept = [
      manageB,
      ["channel-folders", ME, A, "normal"],
      channelFolderKeys.list(OTHER_USER, A, "manage"),
    ];
    for (const key of [manageA, ...kept]) client.setQueryData(key, "x");
    act(() => result.current.openScope(B));
    act(() => result.current.loseRanges(B));
    expect(cached(manageA)).toBe(false);
    expect(kept.map(cached)).toEqual([true, true, true]);
    // 開いている範囲は残るので、知らせない
    expect(result.current.rangeLost).toBe(false);
  });

  it("#506 AC-2: 失った範囲で始めた処理と書き込みだけを止め、残る範囲の分は保つ", async () => {
    const { result, writes, write } = setup();
    await act(() => write(channelFolderKeys.writeIn(ME, A)));
    await act(() => write(channelFolderKeys.writeIn(ME, B)));
    const a = result.current.scopeSignal(A);
    const b = result.current.scopeSignal(B);
    act(() => result.current.openScope(B));
    act(() => result.current.loseRanges(B));
    expect([a.aborted, b.aborted]).toEqual([true, false]);
    expect(writes()).toBe(1);
  });

  it("#506 AC-2: 捨てるものが無く範囲も変わらなければ、書き込みを残す", async () => {
    const { client, result, writes, write } = setup();
    client.setQueryData(manageB, "x");
    await act(() => write());
    act(() => result.current.openScope(B));
    act(() => result.current.loseRanges(B));
    expect(writes()).toBe(1);
    expect(result.current.rangeLost).toBe(false);
  });

  it("#506 AC-2: 開いている範囲を失ったら、書き込みを捨て、始めた処理を止め、知らせる", async () => {
    const { result, writes, write } = setup();
    await act(() => write(channelFolderKeys.writeIn(ME, A)));
    await act(() => write(channelFolderKeys.writeIn(OTHER_USER, A)));
    act(() => result.current.openScope(A));
    const before = result.current.scopeSignal(A);
    act(() => result.current.loseRanges(B));
    expect(before.aborted).toBe(true);
    // 失った範囲では、後から始める処理も止まった合図を受け取る
    expect(result.current.scopeSignal(A).aborted).toBe(true);
    expect(result.current.rangeLost).toBe(true);
    expect(writes()).toBe(1);
    act(() => result.current.clearNotice());
    expect(result.current.rangeLost).toBe(false);
    // 失った後は開いている範囲が無いので、もう一度は知らせない
    act(() => result.current.loseRanges(B));
    expect(result.current.rangeLost).toBe(false);
  });

  it.each([
    [
      "範囲が戻った",
      (range: ReturnType<typeof useManageRange>) => range.loseRanges(A),
    ],
    [
      "全体管理者になった",
      (range: ReturnType<typeof useManageRange>) => range.restoreRanges(),
    ],
  ])("#506 AC-3: %sら、失った範囲の合図を止めたままにしない", (_, restore) => {
    const { result } = setup();
    act(() => result.current.loseRanges(B));
    expect(result.current.scopeSignal(A).aborted).toBe(true);
    act(() => restore(result.current));
    expect(result.current.scopeSignal(A).aborted).toBe(false);
  });
});

describe("#506 AC-1 useManageRange の 403 の後の確かめ", () => {
  const open = () => {
    const view = setup();
    view.client.setQueryData(manageA, "x");
    view.client.setQueryData(manageB, "x");
    view.client.setQueryData(profileKeys.me, profile(A));
    act(() => view.result.current.openScope(A));
    return view;
  };

  it("#506 AC-1: 自部署が替わっていれば、新しい部署の分を残して片付ける", async () => {
    respondProfile(() => HttpResponse.json(profile(B)));
    const { client, result, cached } = open();
    client.setQueryData(authKeys.session, { user: { id: ME } });
    await act(() => result.current.deny(A));
    expect(result.current.rangeLost).toBe(true);
    expect([cached(manageA), cached(manageB)]).toEqual([false, true]);
    expect(client.getQueryData(profileKeys.me)).toEqual(profile(B));
  });

  it("#506 AC-1: 通常の取得の取り消しを待つ間に新しい所属が確定したら、確かめの答えを使わない", async () => {
    respondProfile(() => HttpResponse.json(profile(B)));
    const { client, result, cached } = open();
    vi.spyOn(client, "cancelQueries").mockImplementationOnce(() => {
      client.setQueryData(profileKeys.me, profile(A));
      return Promise.resolve();
    });
    await act(() => result.current.deny(A));
    expect(result.current.rangeLost).toBe(false);
    expect(cached(manageA)).toBe(true);
    expect(client.getQueryData(profileKeys.me)).toEqual(profile(A));
  });

  it("#506 AC-1: 部署が無くなれば、すべての管理の範囲を捨てる", async () => {
    respondProfile(() => HttpResponse.json(profile(null)));
    const { result, cached } = open();
    await act(() => result.current.deny(A));
    expect([cached(manageA), cached(manageB)]).toEqual([false, false]);
  });

  it.each([
    ["同じ部署のまま", profile(A)],
    ["別の利用者の応答", profile(B, OTHER_USER)],
  ])("#506 AC-1: %sなら、何も変えない", async (_, body) => {
    respondProfile(() => HttpResponse.json(body));
    const { client, result, cached } = open();
    await act(() => result.current.deny(A));
    expect(result.current.rangeLost).toBe(false);
    expect(cached(manageA)).toBe(true);
    expect(client.getQueryData(profileKeys.me)).toEqual(profile(A));
  });

  it.each([
    ["資格を失っていた", { kind: "lost" }, undefined],
    ["全体管理者", { kind: "kept" }, ["perm.workspace.create"]],
  ])("#506 AC-1: %sら、部署を確かめない", async (_, kind, permissions) => {
    access.recheck.mockResolvedValue(kind);
    const reads = respondProfile(() => HttpResponse.json(profile(B)));
    const { client, result } = open();
    client.setQueryData(authKeys.session, { permissions });
    await act(() => result.current.deny(A));
    expect(reads.count).toBe(0);
    expect(result.current.rangeLost).toBe(false);
  });

  it("#506 AC-2: 通常のプロフィールの取得だけを中止し、ほかの取得は残す", async () => {
    respondProfile(() => HttpResponse.json(profile(B)));
    const { client, result } = open();
    const never = () => new Promise<never>(() => undefined);
    void client
      .fetchQuery({ queryKey: profileKeys.me, queryFn: never })
      .catch(() => undefined);
    void client
      .fetchQuery({ queryKey: ["unit-506"], queryFn: never })
      .catch(() => undefined);
    void client
      .fetchQuery({ queryKey: [...profileKeys.me, "extra"], queryFn: never })
      .catch(() => undefined);
    await act(() => result.current.deny(A));
    const status = (queryKey: readonly unknown[]) =>
      client.getQueryState(queryKey)?.fetchStatus;
    expect(status(["unit-506"])).toBe("fetching");
    expect(status([...profileKeys.me, "extra"])).toBe("fetching");
    expect(client.getQueryData(profileKeys.me)).toEqual(profile(B));
  });

  it("#506 AC-2: 中止を待つ間に画面の資格を失ったら、結果を使わない", async () => {
    respondProfile(() => HttpResponse.json(profile(B)));
    const { client, result } = open();
    vi.spyOn(client, "cancelQueries").mockImplementationOnce(async () =>
      controller.abort(),
    );
    await act(() => result.current.deny(A));
    expect(client.getQueryData(profileKeys.me)).toEqual(profile(A));
    expect(result.current.rangeLost).toBe(false);
  });

  /** 1回目の専用の取得を保留し、その通信の合図を控える */
  function heldProfile(answer: () => Response) {
    const gate = deferred();
    const request: { signal?: AbortSignal } = {};
    server.use(
      http.get("/api/me/profile", async ({ request: sent }) => {
        request.signal = sent.signal;
        await gate.promise;
        return answer();
      }),
    );
    return { gate, request };
  }
  const started = (request: { signal?: AbortSignal }) =>
    vi.waitFor(() => expect(request.signal).toBeDefined());

  it.each([
    [
      "通常のプロフィールの新しい確定",
      (client: QueryClient) => client.setQueryData(profileKeys.me, profile(A)),
    ],
    [
      "全体管理者への変更",
      (client: QueryClient) =>
        client.setQueryData(authKeys.session, {
          permissions: ["perm.workspace.create"],
        }),
    ],
  ])(
    "#506 AC-2: 確かめの間に%sがあれば、古い答えを使わない",
    async (_, change) => {
      const { gate, request } = heldProfile(() =>
        HttpResponse.json(profile(B)),
      );
      const { client, result, cached } = open();
      const checking = result.current.deny(A);
      await started(request);
      change(client);
      await act(async () => {
        gate.release();
        await checking;
      });
      expect(client.getQueryData(profileKeys.me)).toEqual(profile(A));
      expect(cached(manageA)).toBe(true);
      expect(result.current.rangeLost).toBe(false);
    },
  );

  it("#506 AC-2: 画面を離れたら専用の取得を中止し、遅れた401を共通の処理へ届けない", async () => {
    const unauthenticated = vi.fn();
    setUnauthenticatedHandler(unauthenticated);
    const { gate, request } = heldProfile(() =>
      HttpResponse.json(
        { code: "UNAUTHENTICATED", message: "x" },
        { status: 401 },
      ),
    );
    const { result, unmount } = open();
    const checking = result.current.deny(A);
    await started(request);
    unmount();
    expect(request.signal?.aborted).toBe(true);
    await act(async () => {
      gate.release();
      await checking;
    });
    expect(unauthenticated).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
    setUnauthenticatedHandler(() => undefined);
  });

  it("#506 AC-2: 資格の確かめの間に画面を離れたら、部署を確かめない", async () => {
    const gate = deferred();
    access.recheck.mockReturnValue(gate.promise.then(() => ({ kind: "kept" })));
    const reads = respondProfile(() => HttpResponse.json(profile(B)));
    const { result, unmount } = open();
    const checking = result.current.deny(A);
    unmount();
    await act(async () => {
      gate.release();
      await checking;
    });
    expect(reads.count).toBe(0);
  });

  it("#506 AC-2: 通常のプロフィールが失敗中なら書き換えず、範囲の片付けはする", async () => {
    respondProfile(() => HttpResponse.json(profile(B)));
    const { client, result, cached } = open();
    await client
      .fetchQuery({
        queryKey: profileKeys.me,
        queryFn: () => Promise.reject(new Error("x")),
        staleTime: 0,
      })
      .catch(() => undefined);
    await act(() => result.current.deny(A));
    expect(client.getQueryState(profileKeys.me)?.status).toBe("error");
    expect(cached(manageA)).toBe(false);
  });

  it("#506 AC-3: 確かめの通信の失敗は、今のままにして記録しない", async () => {
    respondProfile(() =>
      HttpResponse.json({ code: "INTERNAL", message: "x" }, { status: 500 }),
    );
    const { result, cached } = open();
    await act(() => result.current.deny(A));
    expect(cached(manageA)).toBe(true);
    expect(reported).not.toHaveBeenCalled();
  });

  it("#506 AC-3: 形の合わない応答は、今のままにして記録する", async () => {
    respondProfile(() => HttpResponse.json({ unexpected: true }));
    const { result } = open();
    await act(() => result.current.deny(A));
    expect(result.current.rangeLost).toBe(false);
    expect(reported).toHaveBeenCalledTimes(1);
  });

  it("#506 AC-2: 確かめ終わったら、画面の合図に足した処理を外す", async () => {
    respondProfile(() => HttpResponse.json(profile(A)));
    const removed = vi.spyOn(controller.signal, "removeEventListener");
    const { result } = open();
    await act(() => result.current.deny(A));
    expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("#506 AC-3: 同じ範囲の確かめは重ねず、終わった後はもう一度確かめる", async () => {
    const reads = respondProfile(() => HttpResponse.json(profile(A)));
    const { result } = open();
    await act(() =>
      Promise.all([result.current.deny(A), result.current.deny(A)]),
    );
    expect(reads.count).toBe(1);
    await act(() => result.current.deny(A));
    expect(reads.count).toBe(2);
  });
});
