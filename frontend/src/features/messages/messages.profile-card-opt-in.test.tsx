// #243：カードの入口を渡した画面だけで投稿者名を押せるようにする契約。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireToggle, respondShellUser } from "../../test/app-shell-harness";
import { ROOM_ID, message, respondMessages } from "../../test/message-handlers";
import { server } from "../../test/server";
import type { RoomMessage } from "./api/message-api";
import { RoomMessages } from "./index";

const ACTIVE = {
  id: "01JTESTUSER000000000000002",
  displayName: "テスト花子",
  isActive: true,
};
type AuthorProfileActions = (author: RoomMessage["author"]) => ReactNode;
type ProfileOptions = {
  renderAuthorProfileActions?: AuthorProfileActions;
  retiredAuthorIds?: readonly string[];
};

beforeEach(() => respondShellUser());

function renderRoom(options: ProfileOptions = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <RoomMessages roomId={ROOM_ID} canPost joined {...options} />
    </QueryClientProvider>,
  );
}

async function activeRow() {
  const log = await screen.findByRole("log");
  await within(log).findByText("[UNIT_TEST]入口243");
  return within(log).getByRole("listitem");
}

describe("#243 投稿者のプロフィールカードの opt-in", () => {
  it("#243 AC-1（範囲）: renderAuthorProfileActions を渡さなければ、有効な投稿者の名前もボタンにならず、行の頭は p のまま", async () => {
    respondMessages([
      message(1, { author: ACTIVE, body: "[UNIT_TEST]入口243" }),
    ]);
    renderRoom();
    const row = await activeRow();
    expect(row.textContent).toContain("テスト花子");
    expect(
      within(row).queryByRole("button", { name: "テスト花子" }),
    ).toBeNull();
    expect(row.querySelector("[popover]")).toBeNull();
    expect(row.firstElementChild?.tagName).toBe("P");
  });

  it("#243 AC-3（範囲）: renderAuthorProfileActions を渡しても、retiredAuthorIds に入っている投稿者はボタンにならず「（退職者）」を併記する", async () => {
    respondMessages([
      message(1, { author: ACTIVE, body: "[UNIT_TEST]入口243" }),
    ]);
    const renderAuthorProfileActions = vi.fn<AuthorProfileActions>(() => (
      <span>[UNIT_TEST]カードの操作243</span>
    ));
    renderRoom({ renderAuthorProfileActions, retiredAuthorIds: [ACTIVE.id] });
    const row = await activeRow();
    expect(row.textContent).toContain("テスト花子");
    expect(row.textContent).toContain("（退職者）");
    expect(
      within(row).queryByRole("button", { name: "テスト花子" }),
    ).toBeNull();
    expect(row.querySelector("[popover]")).toBeNull();
    expect(row.querySelector('[aria-controls^="profile-card-"]')).toBeNull();
    expect(renderAuthorProfileActions).not.toHaveBeenCalled();
  });

  it("#243 AC-2（範囲）: renderAuthorProfileActions の戻り値がカードの中に出て、引数に行の author（id・displayName・isActive）が渡る", async () => {
    respondMessages([
      message(1, { author: ACTIVE, body: "[UNIT_TEST]入口243" }),
    ]);
    server.use(
      http.get("/api/users/:userId/profile-card", () =>
        HttpResponse.json({
          userId: ACTIVE.id,
          displayName: "テスト花子",
          legalName: "テスト本名243花子",
          avatarVersion: null,
          department: { id: "testdept_pc243", name: "[UNIT_TEST]部署243" },
          status: { kind: "available", returnAt: null, message: null },
        }),
      ),
    );
    const renderAuthorProfileActions = vi.fn<AuthorProfileActions>(() => (
      <span>[UNIT_TEST]カードの操作243</span>
    ));
    renderRoom({ renderAuthorProfileActions });
    const row = await activeRow();
    expect(renderAuthorProfileActions).toHaveBeenCalledWith({
      id: "01JTESTUSER000000000000002",
      displayName: "テスト花子",
      isActive: true,
    });
    const trigger = within(row).getByRole("button", {
      name: "テスト花子",
    });
    const panelId = trigger.getAttribute("popovertarget");
    const panel = panelId === null ? null : document.getElementById(panelId);
    if (panel === null) throw new Error("カードの popover がありません");
    fireToggle(panel, "open");
    await within(panel).findByText("テスト本名243花子");
    expect(within(panel).getByText("[UNIT_TEST]カードの操作243")).toBeDefined();
  });
});
