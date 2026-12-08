import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import { server } from "../../test/server";
import { authKeys } from "../auth";
import { ReauthProvider } from "../auth/ReauthProvider";
import { AccountsList } from "./AccountsList";

const base = "/api/admin/accounts";
const accounts = [
  { id: "testuser_463_a", active: true },
  { id: "testuser_463_b", active: false },
  { id: "testuser_463_me", active: true },
].map(({ id, active }) => ({
  id,
  loginId: id,
  active,
  displayName: `表示名 ${id}`,
  email: `${id}@example.com`,
  extension: null,
  jobTitle: null,
  department: null,
  mustChangePassword: false,
  createdAt: "2026-12-06T00:00:00.000Z",
}));

function setup() {
  server.use(
    http.get(base, () =>
      HttpResponse.json({ items: accounts, nextCursor: null }),
    ),
    http.get(`${base}/department-options`, () =>
      HttpResponse.json({ items: [] }),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(authKeys.session, {
    user: accounts[2],
    permissions: ["perm.account.create"],
    mustChangePassword: false,
  });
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
  return user;
}

async function row(id: string) {
  return within(await screen.findByRole("row", { name: new RegExp(id) }));
}

it("#463 AC-4: 直接の操作ボタンにIDを含む読み上げ名と短い表示名がある", async () => {
  setup();
  const active = await row("testuser_463_a");
  const inactive = await row("testuser_463_b");
  expect(
    active.getByRole("button", { name: "testuser_463_aの情報を変更" })
      .textContent,
  ).toBe("情報を変更");
  expect(
    active.getByRole("button", { name: "testuser_463_aを異動" }).textContent,
  ).toBe("異動");
  expect(
    active.getByRole("button", { name: "testuser_463_aを無効化" }).textContent,
  ).toBe("無効化");
  expect(
    inactive.getByRole("button", { name: "testuser_463_bを再有効化" })
      .textContent,
  ).toBe("再有効化");
  expect(
    inactive.queryByRole("button", { name: /情報を変更|異動|再発行|無効化/ }),
  ).toBeNull();
  expect(
    (await row("testuser_463_me")).queryByRole("button", { name: /無効化/ }),
  ).toBeNull();
});

it.each([
  ["の情報を変更", "情報を変更", "社員情報の変更"],
  ["を異動", "異動", "部署の異動"],
  ["のパスワードを再発行", "再発行", "パスワードの再発行"],
  ["を無効化", "無効化", "アカウントの無効化"],
])(
  "#463 AC-3・AC-4・#127 AC-1h: 有効な行のメニューから%sを開く",
  async (suffix, label, dialogName) => {
    const user = setup();
    const active = await row("testuser_463_a");
    await user.click(
      active.getByRole("button", { name: "testuser_463_aの操作" }),
    );
    const menu = within(
      active.getByRole("menu", { name: "testuser_463_aの操作" }),
    );
    expect(menu.getAllByRole("menuitem")).toHaveLength(4);
    const item = menu.getByRole("menuitem", {
      name: `testuser_463_a${suffix}`,
    });
    expect(item.textContent).toBe(label);
    await user.click(item);
    expect(
      await screen.findByRole("dialog", { name: dialogName }),
    ).toBeTruthy();
  },
);

it("#463 AC-3・AC-4: 自分のメニューに無効化がなく、無効な行のメニューには再有効化がある", async () => {
  const user = setup();
  const me = await row("testuser_463_me");
  await user.click(me.getByRole("button", { name: "testuser_463_meの操作" }));
  const menu = within(me.getByRole("menu"));
  expect(menu.getAllByRole("menuitem")).toHaveLength(2);
  expect(menu.queryByRole("menuitem", { name: /無効化/ })).toBeNull();
  await user.keyboard("{Escape}");
  const inactive = await row("testuser_463_b");
  await user.click(
    inactive.getByRole("button", { name: "testuser_463_bの操作" }),
  );
  const inactiveMenu = within(inactive.getByRole("menu"));
  expect(inactiveMenu.getAllByRole("menuitem")).toHaveLength(1);
  await user.click(
    inactiveMenu.getByRole("menuitem", { name: "testuser_463_bを再有効化" }),
  );
  expect(await screen.findByRole("dialog", { name: /再有効化/ })).toBeTruthy();
});
