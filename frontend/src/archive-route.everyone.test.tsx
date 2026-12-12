import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  installDomStubs,
  renderApp,
  type DomStubs,
} from "./test/app-shell-harness";
import {
  CHANNEL_DELETE_PERMISSION,
  CHANNEL_EDIT_PERMISSION,
  respondArchivedItems,
  respondChannelAdminSession,
} from "./test/channel-admin-handlers";

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
});
afterEach(() => {
  stubs.restore();
});

it.each([
  ["一般社員", []],
  ["部署のオーナー", [CHANNEL_DELETE_PERMISSION, CHANNEL_EDIT_PERMISSION]],
  [
    "全体管理者",
    [
      CHANNEL_DELETE_PERMISSION,
      CHANNEL_EDIT_PERMISSION,
      "perm.workspace.create",
    ],
  ],
])(
  "#499 2-6 AC-6（AC-1）: %s にサイドバーとドロワーの入口が出る",
  async (_label, permissions) => {
    respondChannelAdminSession(permissions);
    respondArchivedItems(() => ({ items: [], nextCursor: null }));
    const { user } = renderApp("/archive");
    expect(
      await screen.findByRole("heading", { name: "アーカイブ", level: 1 }),
    ).toBeTruthy();
    const sidebar = await screen.findByRole("navigation", {
      name: "メインメニュー",
    });
    const link = within(sidebar).getByRole("link", { name: "アーカイブ" });
    expect(link.getAttribute("href")).toBe("/archive");
    expect(link.closest("details")).toBeNull();

    await user.click(screen.getByRole("button", { name: "メニューを開く" }));
    const drawer = within(await screen.findByRole("dialog"));
    const drawerLink = drawer.getByRole("link", { name: "アーカイブ" });
    expect(drawerLink.getAttribute("href")).toBe("/archive");
    expect(drawerLink.closest("details")).toBeNull();
  },
);
