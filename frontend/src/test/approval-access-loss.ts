// #506（506-b）の S-11・S-29 の資格喪失のテストで使う共通の準備（架空のデータのみ）。
import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect } from "vitest";
import { authKeys } from "../features/auth";
import { findHome, renderApp, SHELL_USER } from "./app-shell-harness";
import { server } from "./server";

// 画面の層（pages）のテストは services を直接読まないため、401 の処理の差し替えをここから渡す
export { setUnauthenticatedHandler } from "../services/api-client";

export type AppRender = ReturnType<typeof renderApp>;

export const TARGET_LOST = "この申請は審査できなくなったため、閉じました";

/** セッションの応答を、テストの途中で差し替えられるようにする */
export function approvalSession(permission: string, fresh = true) {
  const state = {
    permissions: [permission],
    sessions: 0,
    signedIn: true,
    reauthenticatedAt: fresh
      ? new Date().toISOString()
      : (null as string | null),
  };
  const body = () => ({
    user: SHELL_USER,
    permissions: state.permissions,
    mustChangePassword: false,
    reauthenticatedAt: state.reauthenticatedAt,
  });
  server.use(
    http.get("/api/auth/session", () => {
      state.sessions += 1;
      return state.signedIn
        ? HttpResponse.json(body())
        : HttpResponse.json(
            { code: "UNAUTHENTICATED", message: "ログインしてください" },
            { status: 401 },
          );
    }),
    http.post("/api/auth/logout", () => {
      state.signedIn = false;
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/auth/login", () => {
      state.signedIn = true;
      return HttpResponse.json(body());
    }),
    // ログインの画面とホームが読む
    http.get("/api/setup/status", () =>
      HttpResponse.json({ setupRequired: false }),
    ),
    http.get("/api/health", () => HttpResponse.json({ status: "ok" })),
  );
  return state;
}

/** ログアウトして、同じ利用者で入り直し、審査の画面を開く（送信中の要求は取り消されない） */
export async function signInAgain(
  { user, client }: Pick<AppRender, "user" | "client">,
  menu: "チャンネル承認" | "案件承認",
) {
  await user.click(screen.getByRole("button", { name: "ログアウト" }));
  await user.type(await screen.findByLabelText("ユーザーID"), "testuser_001");
  await user.type(
    screen.getByLabelText("パスワード", { selector: "input" }),
    "TestPass123!",
  );
  await user.click(screen.getByRole("button", { name: "ログイン" }));
  await findHome();
  // ログインの応答は権限を持たないため、セッションを取り直してメニューを出す
  await act(() => client.refetchQueries({ queryKey: authKeys.session }));
  await waitFor(() =>
    expect(
      screen.queryByRole("link", { name: menu }) ??
        screen.queryByText("承認", { exact: true }),
    ).not.toBeNull(),
  );
  await openFromMenu(user, menu);
}

/** 応答を、テストが解くまで止める */
export function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** 書き込みの変数（理由・候補）を、文字列にして調べる */
export const mutationVariables = (client: QueryClient) =>
  JSON.stringify(
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.variables),
  );

/** 全クエリのキャッシュの中身 */
export const cachedData = (client: QueryClient) =>
  JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
  );

export async function expectHomeWithNotice(text: string) {
  const main = await findHome();
  expect((await within(main).findByText(text)).textContent).toContain(text);
  expect(screen.getByTestId("path").textContent).toBe("/");
  expect(screen.queryByRole("dialog")).toBeNull();
}

export const waitForNoMutations = (client: QueryClient) =>
  waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));

export const sleep = () => new Promise((resolve) => setTimeout(resolve, 20));

/** 左のメニューで画面を離れて、審査の画面を開き直す（理由の入力は、このテストの描画では確認なしで捨てる） */
export async function leaveAndReturn(
  user: AppRender["user"],
  menu: "チャンネル承認" | "案件承認",
) {
  await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]!);
  await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/"));
  await openFromMenu(user, menu);
}

async function openFromMenu(
  user: AppRender["user"],
  menu: "チャンネル承認" | "案件承認",
) {
  if (screen.queryByRole("link", { name: menu }) === null)
    await user.click(screen.getAllByText("承認", { exact: true })[0]!);
  await user.click(screen.getAllByRole("link", { name: menu })[0]!);
}

/** 書き込みの結果の本文を、状態の更新のたびに集める */
export function watchMutationData(client: QueryClient) {
  const seen: unknown[] = [];
  client.getMutationCache().subscribe((event) => {
    if (event.mutation?.state.data !== undefined)
      seen.push(event.mutation.state.data);
  });
  return () => JSON.stringify(seen);
}
