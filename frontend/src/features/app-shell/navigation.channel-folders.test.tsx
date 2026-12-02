import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { AdminMenu } from "./AdminMenu";
import { adminNavGroups, visibleAdminGroups } from "./navigation";

describe("#418 2-7 AC-1: FE-01 管理メニューの共通フォルダ", () => {
  it("#418 2-7 AC-1: FE-01 部署のチャンネル管理の後に、専用権限の共通フォルダを置く", () => {
    const visible = visibleAdminGroups(
      adminNavGroups,
      new Set([
        "perm.workspace.create",
        "perm.channel.edit",
        "perm.channel.folder.manage",
      ]),
    );
    const group = visible.find((entry) => entry.id === "department");
    expect(group?.label).toBe("部署");
    expect(group?.items.map((item) => item.label)).toEqual([
      "部署管理",
      "チャンネル管理",
      "共通フォルダ",
    ]);
    expect(group?.items.at(-1)).toEqual({
      id: "channel-folders",
      label: "共通フォルダ",
      to: "/channel-folders",
      requires: "perm.channel.folder.manage",
    });
  });

  it("#418 2-7 AC-1: FE-01 フォルダ管理権限だけでも部署のまとまりと共通フォルダを表示する", () => {
    render(
      <MemoryRouter>
        <AdminMenu
          groups={adminNavGroups}
          permissions={new Set(["perm.channel.folder.manage"])}
        />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "共通フォルダ" });
    expect(link.getAttribute("href")).toBe("/channel-folders");
    expect(screen.getByText("部署")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "部署管理" })).toBeNull();
    expect(screen.queryByRole("link", { name: "チャンネル管理" })).toBeNull();
  });

  it.each([
    { permissions: [] },
    { permissions: ["perm.workspace.create"] },
    { permissions: ["perm.channel.edit"] },
    { permissions: ["perm.workspace.manage"] },
  ])(
    "#418 2-7 AC-1: FE-01 フォルダ管理以外の権限($permissions)ではリンクを出さない",
    ({ permissions }) => {
      render(
        <MemoryRouter>
          <AdminMenu
            groups={adminNavGroups}
            permissions={new Set(permissions)}
          />
        </MemoryRouter>,
      );
      expect(screen.queryByRole("link", { name: "共通フォルダ" })).toBeNull();
    },
  );
});
