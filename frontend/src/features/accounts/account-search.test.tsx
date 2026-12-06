import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { server } from "../../test/server";
import { authKeys } from "../auth";
import { ReauthProvider } from "../auth/ReauthProvider";
import { AccountsList } from "./AccountsList";

const BASE = "/api/admin/accounts";
const DEPT = { id: "01JTEST463DEPT000000000001", name: "[UNIT_TEST]463部署" };
const A = "testuser_463_a";
const B = "testuser_463_b";
const C = "testuser_463_c";

function page(ids: string[], nextCursor: string | null = null, active = true) {
  return HttpResponse.json({
    items: ids.map((id) => ({
      id,
      loginId: id,
      displayName: `表示名 ${id}`,
      email: `${id}@example.com`,
      extension: null,
      jobTitle: null,
      department: DEPT,
      active,
      mustChangePassword: false,
      createdAt: "2026-12-06T00:00:00.000Z",
    })),
    nextCursor,
  });
}

function setup(
  list: (query: URLSearchParams) => Response | Promise<Response>,
  options = () => HttpResponse.json({ items: [DEPT] }),
) {
  const calls: Record<string, string>[] = [];
  server.use(
    http.get(BASE, ({ request }) => {
      const query = new URL(request.url).searchParams;
      calls.push(Object.fromEntries(query));
      return list(query);
    }),
    http.get(`${BASE}/department-options`, options),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(authKeys.session, {
    user: {
      id: "testuser_463_admin",
      loginId: "testuser_463_admin",
      displayName: "テスト管理者",
    },
    permissions: ["perm.account.create"],
    mustChangePassword: false,
    reauthenticatedAt: new Date().toISOString(),
  });
  const user = userEvent.setup();
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ReauthProvider>
          <AccountsList />
        </ReauthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls, user, unmount: rendered.unmount, client };
}

const keyword = () =>
  screen.getByRole("textbox", { name: "ユーザーIDか表示名で検索" });
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });
const department = () => screen.getByRole("combobox", { name: "所属部署" });
const state = () => screen.getByRole("combobox", { name: "状態" });
const input = (value: string) =>
  fireEvent.change(keyword(), { target: { value } });

function gate() {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

function serverError() {
  return HttpResponse.json(
    { code: "INTERNAL_ERROR", message: "テストの取得エラー" },
    { status: 500 },
  );
}

function fieldMessage(field: HTMLElement) {
  return (field.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

it("#463 AC-1・AC-2: 入力中は取得せず、Enterで条件を確定し続きにも同じ条件を送る", async () => {
  const { calls, user } = setup((query) =>
    query.has("cursor") ? page([C]) : page([query.has("q") ? B : A], "next"),
  );
  await screen.findByText(A);
  expect(state()).toHaveProperty("value", "all");
  expect(calls).toEqual([{ state: "all" }]);
  const choices = within(department());
  expect(choices.getByRole("option", { name: "すべて" })).toBeTruthy();
  expect(choices.getByRole("option", { name: "所属なし" })).toBeTruthy();
  expect(await choices.findByRole("option", { name: DEPT.name })).toBeTruthy();
  input(" 　検索語　 ");
  await user.selectOptions(department(), "none");
  await user.selectOptions(state(), "inactive");
  expect(calls).toHaveLength(1);
  keyword().focus();
  await user.keyboard("{Enter}");
  await screen.findByText(B);
  const filter = { q: "検索語", department: "none", state: "inactive" };
  expect(calls[1]).toEqual(filter);
  await user.click(button("次のページ"));
  await screen.findByText(C);
  expect(calls[2]).toEqual({ ...filter, cursor: "next" });
  input(" 　");
  await user.click(button("検索"));
  await screen.findByText(A);
  expect(calls[3]).toEqual({ department: "none", state: "inactive" });
});

it("#463 AC-1: 101文字は欄にエラーを出して要求を送らない", async () => {
  const { calls, user } = setup(() => page([A]));
  await screen.findByText(A);
  input(` 　${"𠮷".repeat(50)}長　 `);
  await user.click(button("検索"));
  expect(keyword().getAttribute("aria-invalid")).toBe("true");
  expect(fieldMessage(keyword())).toContain("100");
  expect(calls).toHaveLength(1);
});

it("#463 AC-1: 422の検索語エラーを検索欄へ結び付ける", async () => {
  const { user } = setup((query) =>
    query.has("q")
      ? HttpResponse.json(
          {
            code: "VALIDATION_ERROR",
            message: "検索語を確かめてください",
            fields: ["q"],
          },
          { status: 422 },
        )
      : page([A]),
  );
  await screen.findByText(A);
  input("検索語");
  await user.click(button("検索"));
  await waitFor(() =>
    expect(keyword().getAttribute("aria-invalid")).toBe("true"),
  );
  expect(fieldMessage(keyword())).toContain("検索語を確かめてください");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("#463 AC-2: 条件なしと条件ありの0件を表示する", async () => {
  const { user } = setup(() => page([]));
  await screen.findByText("アカウントがありません");
  input("該当なし");
  await user.click(button("検索"));
  await screen.findByText("該当するアカウントがありません");
  expect(screen.queryByText("アカウントがありません")).toBeNull();
});

it("#463 AC-2: 一覧取得の失敗を知らせ、明示的に再読み込みできる", async () => {
  let fail = true;
  const { user, calls } = setup(() => (fail ? serverError() : page([A])));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "取得できませんでした",
  );
  expect(screen.queryByText(/アカウントがありません/)).toBeNull();
  expect(calls).toHaveLength(1);
  fail = false;
  await user.click(button("再読み込み"));
  await screen.findByText(A);
  expect(calls).toHaveLength(2);
});

it("#463 AC-2: 部署候補の取得に失敗しても所属なしで絞れる", async () => {
  const { calls, user } = setup(() => page([A]), serverError);
  await screen.findByText(A);
  await waitFor(() =>
    expect(fieldMessage(department())).toContain("取得できませんでした"),
  );
  expect(
    within(department())
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["すべて", "所属なし"]);
  expect(screen.queryByRole("alert")).toBeNull();
  await user.selectOptions(department(), "none");
  await user.click(button("検索"));
  await waitFor(() =>
    expect(calls.at(-1)).toEqual({ department: "none", state: "all" }),
  );
});

it("#463 AC-2: 条件を往復すると古い行を出さず最初のページを読み、同じ条件での送信中も取得が続く", async () => {
  const held = gate();
  let revisiting = false;
  const abort = vi.spyOn(XMLHttpRequest.prototype, "abort");
  const { calls, user } = setup(async (query) => {
    if (query.get("q") === "B") return page([C]);
    if (query.has("cursor")) return page([B]);
    if (revisiting) {
      await held.pending;
      return page([A]);
    }
    return page([A], "old-cursor");
  });
  try {
    await screen.findByText(A);
    await user.click(button("次のページ"));
    await screen.findByText(B);
    input("B");
    await user.click(button("検索"));
    await screen.findByText(C);
    expect(screen.queryByText(A)).toBeNull();
    expect(screen.queryByText(B)).toBeNull();
    revisiting = true;
    input("");
    await user.click(button("検索"));
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(screen.getByText("読み込み中です")).toBeTruthy();
    for (const id of [A, B, C]) expect(screen.queryByText(id)).toBeNull();
    expect(calls[3]).toEqual({ state: "all" });
    const aborts = abort.mock.calls.length;
    await user.click(button("検索"));
    expect(abort).toHaveBeenCalledTimes(aborts);
    expect(calls).toHaveLength(4);
  } finally {
    held.release();
    abort.mockRestore();
  }
  await screen.findByText(A);
  expect(screen.queryByText(B)).toBeNull();
});

it("#463 AC-2: 画面を離れると古い条件の取得を取り消す", async () => {
  const held = gate();
  // MSW は XHR から作る Request に中断を伝えないため、実際の通信の中断を観測する。
  const abort = vi.spyOn(XMLHttpRequest.prototype, "abort");
  const { calls, unmount } = setup(async () => {
    await held.pending;
    return page([A]);
  });
  try {
    await within(department()).findByRole("option", { name: DEPT.name });
    expect(calls).toEqual([{ state: "all" }]);
    expect(abort).not.toHaveBeenCalled();
    unmount();
    expect(abort).toHaveBeenCalledOnce();
  } finally {
    held.release();
    abort.mockRestore();
  }
});

it("#463 AC-2: 無効化後の取り直し中は次ページを止め、最新のカーソルで続きを取る", async () => {
  const held = gate();
  let deactivated = false;
  server.use(
    http.post(`${BASE}/${A}/deactivate`, () => {
      deactivated = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { calls, user } = setup(async (query) => {
    if (deactivated) {
      await held.pending;
      return query.has("cursor") ? page([C]) : page([B], "fresh-first");
    }
    return query.has("cursor")
      ? page([B], "stale-last")
      : page([A], "stale-first");
  });
  try {
    await screen.findByText(A);
    await user.selectOptions(state(), "active");
    await user.click(button("検索"));
    await waitFor(() => expect(calls.at(-1)).toEqual({ state: "active" }));
    await screen.findByText(A);
    await user.click(button("次のページ"));
    await screen.findByText(B);
    const row = await screen.findByRole("row", { name: new RegExp(A) });
    await user.click(within(row).getByRole("button", { name: `${A}を無効化` }));
    const dialog = within(
      await screen.findByRole("dialog", { name: /無効化/ }),
    );
    await user.click(dialog.getByRole("button", { name: "無効化する" }));
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(button("次のページ").disabled).toBe(true);
    expect(row.closest('[aria-busy="true"]')).toBeTruthy();
    fireEvent.click(button("次のページ"));
    expect(calls).toHaveLength(4);
  } finally {
    held.release();
  }
  await screen.findByText("アカウントを無効化しました");
  await screen.findByText(C);
  expect(screen.queryByText(A)).toBeNull();
  expect(calls.slice(3)).toEqual([
    { state: "active" },
    { state: "active", cursor: "fresh-first" },
  ]);
});

it("#463 AC-3・AC-4: 再有効化を閉じた後で起点が消えたら一覧にフォーカスを移す", async () => {
  const held = gate();
  let reactivated = false;
  server.use(
    http.post(`${BASE}/${A}/reactivate`, () => {
      reactivated = true;
      return HttpResponse.json({
        id: A,
        initialPassword: "FAKE_SECRET_FOR_TEST",
      });
    }),
  );
  const { user } = setup(async () => {
    if (!reactivated) return page([A], null, false);
    await held.pending;
    return page([]);
  });
  try {
    await screen.findByText(A);
    await user.selectOptions(state(), "inactive");
    await user.click(button("検索"));
    const trigger = await screen.findByRole("button", {
      name: `${A}を再有効化`,
    });
    await user.click(trigger);
    const dialog = within(
      await screen.findByRole("dialog", { name: /再有効化/ }),
    );
    await user.selectOptions(
      dialog.getByRole("combobox", { name: "所属部署" }),
      DEPT.id,
    );
    await user.click(dialog.getByRole("button", { name: "再有効化する" }));
    await user.click(await dialog.findByRole("button", { name: "閉じる" }));
    expect(document.activeElement).toBe(trigger);
  } finally {
    held.release();
  }
  await screen.findByText("該当するアカウントがありません");
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "アカウントの一覧" }),
  );
});
