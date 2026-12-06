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
const NAME = "社員情報の変更";
const CONFIRM = "新しいメールアドレスが会社発行のものだと確認しました";
const accounts = [
  { loginId: "testuser_info_admin", active: true },
  { loginId: "testuser_info_active", active: true },
  { loginId: "testuser_info_inactive", active: false },
].map(({ loginId, active }, i) => ({
  id: `01JTEST221XACCOUNT00000000${i}`,
  loginId,
  displayName: `${loginId}の表示名`,
  department: active
    ? { id: "01JTEST221XDEPT00000000001", name: "テスト部署" }
    : null,
  email: `${loginId}@example.com`,
  extension: "123-456",
  jobTitle: "テスト役職",
  active,
  mustChangePassword: false,
  createdAt: "2026-12-04T00:00:00.000Z",
}));

function renderList(
  options: {
    reauthenticated?: boolean;
    save?: () => Response | Promise<Response>;
  } = {},
) {
  const calls: { id: string; body: unknown }[] = [];
  server.use(
    http.get(BASE, () =>
      HttpResponse.json({ items: accounts, nextCursor: null }),
    ),
    http.get(`${BASE}/department-options`, () =>
      HttpResponse.json({
        items: [{ id: "01JTEST221XDEPT00000000001", name: "テスト部署" }],
      }),
    ),
    http.patch(`${BASE}/:id`, async ({ params, request }) => {
      calls.push({ id: String(params.id), body: await request.json() });
      return options.save?.() ?? new HttpResponse(null, { status: 204 });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const admin = accounts[0];
  client.setQueryData(authKeys.session, {
    user: admin,
    permissions: ["perm.account.create"],
    mustChangePassword: false,
    reauthenticatedAt:
      options.reauthenticated === false ? null : new Date().toISOString(),
  });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ReauthProvider>
          <AccountsList />
        </ReauthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user, calls, invalidate };
}

const rowFor = (suffix: string) =>
  screen.findByRole("row", { name: new RegExp(`testuser_info_${suffix}`) });
const edit = (row: HTMLElement, suffix: string) =>
  within(row).getByRole("button", {
    name: `testuser_info_${suffix}の情報を変更`,
  });
const getDialog = () => screen.findByRole("dialog", { name: NAME });
const dialog = () => screen.queryByRole("dialog", { name: NAME });

function fieldMessages(field: HTMLElement) {
  return (field.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(edit(await rowFor("active"), "active"));
  const element = await getDialog();
  const ui = within(element);
  return {
    element,
    ui,
    jobTitle: ui.getByLabelText<HTMLInputElement>(/役職/),
    email: ui.getByLabelText<HTMLInputElement>("メールアドレス", {
      exact: true,
    }),
    extension: ui.getByLabelText<HTMLInputElement>(/内線番号/),
    save: ui.getByRole<HTMLButtonElement>("button", { name: "保存する" }),
    cancel: ui.getByRole<HTMLButtonElement>("button", { name: "キャンセル" }),
  };
}

it("#221 AC-1a・AC-1e T-23: 有効な社員と自分の行にだけ操作を表示する", async () => {
  renderList();
  expect(edit(await rowFor("active"), "active")).toBeTruthy();
  expect(edit(await rowFor("admin"), "admin")).toBeTruthy();
  expect(
    within(await rowFor("inactive")).queryByRole("button", {
      name: /情報を変更/,
    }),
  ).toBeNull();
});

it("#221 AC-1 T-24: 対象と現在の値を表示し、ダイアログにフォーカスを移す", async () => {
  const { user } = renderList();
  const form = await open(user);
  expect(form.element.textContent).toContain("testuser_info_activeの表示名");
  expect(form.element.textContent).toContain("社員ID testuser_info_active");
  expect(form.jobTitle.value).toBe("テスト役職");
  expect(form.email.value).toBe("testuser_info_active@example.com");
  expect(form.extension.value).toBe("123-456");
  expect(form.element.textContent).toContain("変更前後の値は記録しません");
  expect(form.element.contains(document.activeElement)).toBe(true);
});

it.each([
  ["email", "メールアドレス", "testuser_info_invalid"],
  ["email", "メールアドレス", `${"a".repeat(243)}@example.com`],
  ["jobTitle", "役職", "役".repeat(31)],
  ["extension", "内線番号", "abc"],
] as const)(
  "#221 AC-1c T-25: %s の入力が不正なら欄にエラーを表示し、要求を送らない",
  async (field, label, value) => {
    const { user, calls } = renderList();
    const form = await open(user);
    fireEvent.change(form[field], { target: { value } });
    await user.click(form.save);
    await waitFor(() =>
      expect(form[field].getAttribute("aria-invalid")).toBe("true"),
    );
    expect(fieldMessages(form[field])).toContain(label);
    expect(calls).toEqual([]);
  },
);

it("#221 AC-1b T-26・T-28: メールを変えた場合だけ確認を必須とし、確認したメールだけを送る", async () => {
  const { user, calls } = renderList();
  const form = await open(user);
  expect(form.ui.queryByRole("checkbox", { name: CONFIRM })).toBeNull();
  const email = "testuser_info_changed@example.com";
  fireEvent.change(form.email, { target: { value: email } });
  const checkbox = form.ui.getByRole("checkbox", { name: CONFIRM });
  await user.click(form.save);
  expect(calls).toEqual([]);
  await waitFor(() =>
    expect(checkbox.getAttribute("aria-invalid")).toBe("true"),
  );
  expect(fieldMessages(checkbox)).toContain("会社発行");
  await user.click(checkbox);
  await user.click(form.save);
  await waitFor(() =>
    expect(calls).toEqual([
      { id: accounts[1]?.id, body: { email, emailConfirmed: true } },
    ]),
  );
});

it("#221 AC-1 T-27: 変更が無ければ知らせ、送信も再認証もしない", async () => {
  const { user, calls } = renderList({ reauthenticated: false });
  const form = await open(user);
  await user.click(form.save);
  expect((await form.ui.findByRole("alert")).textContent).toContain(
    "変更された項目がありません",
  );
  expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
  expect(calls).toEqual([]);
});

it("#221 AC-1 T-28・T-31: 空にした項目だけを null で送り、成功後に閉じて一覧とプロフィールを取り直す", async () => {
  const { user, calls, invalidate } = renderList();
  const form = await open(user);
  await user.clear(form.jobTitle);
  await user.clear(form.extension);
  await user.click(form.save);
  await waitFor(() => expect(dialog()).toBeNull());
  expect(calls).toEqual([
    { id: accounts[1]?.id, body: { jobTitle: null, extension: null } },
  ]);
  expect(
    screen
      .getAllByRole("status")
      .some((status) => status.textContent === "社員情報を変更しました"),
  ).toBe(true);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["accounts"] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["profile"] });
});

it("#221 AC-1d T-29: 保存時に再認証を求め、中止したら知らせて送信しない", async () => {
  const { user, calls } = renderList({ reauthenticated: false });
  const form = await open(user);
  expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
  fireEvent.change(form.jobTitle, { target: { value: "変更後の役職" } });
  await user.click(form.save);
  const reauth = await screen.findByRole("dialog", { name: "再認証" });
  expect(reauth.textContent).toContain(NAME);
  expect(calls).toEqual([]);
  await user.click(within(reauth).getByRole("button", { name: "キャンセル" }));
  expect((await form.ui.findByRole("alert")).textContent).toContain(
    "再認証が完了しなかった",
  );
  expect(calls).toEqual([]);
});

it.each([
  [
    422,
    "VALIDATION_ERROR",
    { fields: ["extension"] },
    "extension",
    "テスト用エラー",
  ],
  [
    409,
    "CONFLICT",
    { fields: ["email"], reason: "email_taken" },
    "email",
    "テスト用エラー",
  ],
  [409, "CONFLICT", { reason: "inactive" }, "alert", "テスト用エラー"],
  [403, "FORBIDDEN", {}, "alert", "アカウントを管理する権限がありません"],
  [404, "NOT_FOUND", {}, "alert", "対象が見つかりません"],
] as const)(
  "#221 AC-1 T-30: %s のエラーをダイアログの該当箇所に表示する",
  async (status, code, extra, location, text) => {
    const { user } = renderList({
      save: () =>
        HttpResponse.json(
          { code, message: "テスト用エラー", ...extra },
          { status },
        ),
    });
    const form = await open(user);
    fireEvent.change(form.jobTitle, { target: { value: "変更後の役職" } });
    await user.click(form.save);
    if (location === "alert") {
      expect((await form.ui.findByRole("alert")).textContent).toContain(text);
    } else {
      await waitFor(() =>
        expect(fieldMessages(form[location])).toContain(text),
      );
    }
    expect(dialog()).toBe(form.element);
  },
);

it("#221 AC-1 T-32: 保存中は再送信やキャンセルができない", async () => {
  let finish: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { user, calls } = renderList({
    save: async () => {
      await pending;
      return new HttpResponse(null, { status: 204 });
    },
  });
  const form = await open(user);
  try {
    fireEvent.change(form.jobTitle, { target: { value: "変更後の役職" } });
    await user.click(form.save);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(form.save.disabled).toBe(true);
    expect(form.cancel.disabled).toBe(true);
    expect(
      fireEvent(form.element, new Event("cancel", { cancelable: true })),
    ).toBe(false);
  } finally {
    finish?.();
  }
  await waitFor(() => expect(dialog()).toBeNull());
});
