// #506 AC-2：全部署の取得は、利用者が分かり、使う画面のときだけ行う。全体管理者でなくなったら捨てる。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { server } from "../../test/server";
import { authKeys } from "../auth";
import { departmentKeys } from "./query-keys";
import {
  useAllDepartments,
  useForgetAllDepartmentsOnRoleLoss,
} from "./useAllDepartments";

const wrap =
  (client: QueryClient) =>
  ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

describe("#506 AC-2 useAllDepartments", () => {
  it.each([
    ["使わない画面", "01JTEST506ALLDEPTUSER00001", false],
    ["利用者が分からない間", undefined, true],
  ])("#506 AC-2: %sは取得しない", (_, userId, enabled) => {
    const client = new QueryClient();
    const { result } = renderHook(() => useAllDepartments(userId, enabled), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    expect(result.current.fetchStatus).toBe("idle");
  });

  it("#506 AC-2: ページ送りが同じ位置を返し続けたら、繰り返さずに失敗にする", async () => {
    server.use(
      http.get("/api/admin/departments", () =>
        HttpResponse.json({ items: [], nextCursor: "[UNIT_TEST_506]同じ" }),
      ),
    );
    const { result } = renderHook(
      () => useAllDepartments("01JTEST506ALLDEPTUSER00001", true),
      { wrapper: wrap(new QueryClient()) },
    );
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("繰り返されています");
  });
});

describe("#506 AC-2 useForgetAllDepartmentsOnRoleLoss", () => {
  const ME = "01JTEST506ALLDEPTUSER00001";
  const mine = departmentKeys.allForUser(ME);
  const others = departmentKeys.allForUser("01JTEST506ALLDEPTUSER00002");

  async function forgetWith(session: object | null) {
    const client = new QueryClient();
    client.setQueryData(mine, []);
    client.setQueryData(others, []);
    server.use(
      http.get("/api/auth/session", () =>
        session === null
          ? new Promise<never>(() => undefined)
          : HttpResponse.json(session),
      ),
    );
    if (session !== null) client.setQueryData(authKeys.session, session);
    renderHook(() => useForgetAllDepartmentsOnRoleLoss(), {
      wrapper: wrap(client),
    });
    return [mine, others].map((key) => client.getQueryData(key) !== undefined);
  }

  it("#506 AC-2: 資格の喪失がキャッシュに確定した時点で、描画を待たずに中止し、遅れた応答を入れない", async () => {
    const client = new QueryClient();
    const admin = {
      user: { id: ME },
      permissions: ["perm.workspace.create"],
    };
    client.setQueryData(authKeys.session, admin);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let requests = 0;
    server.use(
      http.get("/api/auth/session", () => HttpResponse.json(admin)),
      http.get("/api/admin/departments", async () => {
        requests += 1;
        await held;
        return HttpResponse.json({ items: [], nextCursor: null });
      }),
    );
    renderHook(() => useForgetAllDepartmentsOnRoleLoss(), {
      wrapper: wrap(client),
    });
    const read = client
      .fetchQuery({
        queryKey: mine,
        queryFn: ({ signal }) =>
          fetch("/api/admin/departments", { signal }).then((response) =>
            response.json(),
          ),
      })
      .catch(() => "中止");
    await waitFor(() => expect(requests).toBe(1));
    const written: unknown[] = [];
    client.getQueryCache().subscribe(({ query }) => {
      if (query.queryKey[2] === ME && query.state.data !== undefined)
        written.push(query.state.data);
    });
    // act で包まない。描画の通知が届く前に応答を返す
    client.setQueryData(authKeys.session, { ...admin, permissions: [] });
    expect(client.getQueryState(mine)).toBeUndefined();
    release();
    await expect(read).resolves.toBe("中止");
    expect(written).toEqual([]);
  });

  it.each([
    ["権限の欄が無い", { user: { id: ME } }, [false, true]],
    [
      "全体管理者の権限が無い",
      { user: { id: ME }, permissions: ["perm.channel.folder.manage"] },
      [false, true],
    ],
    [
      "全体管理者",
      { user: { id: ME }, permissions: ["perm.workspace.create"] },
      [true, true],
    ],
    ["取得できていない", null, [true, true]],
  ])(
    "#506 AC-2: セッションが%sときの、自分と他の利用者の一覧の残り方",
    async (_, session, kept) => {
      await expect(forgetWith(session)).resolves.toEqual(kept);
    },
  );
});
