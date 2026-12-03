import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  installDomStubs,
  renderApp,
  respondShellUser,
} from "../../test/app-shell-harness";
import {
  PERSONAL_FOLDERS,
  PERSONAL_ITEMS,
  channelPersonalItem,
  deferredPersonalResponse,
  folderList,
  itemList,
  mockPersonalLists,
  personalId,
} from "../../test/personal-space-handlers";
import { server } from "../../test/server";
import { PersonalFolderSection } from "./components/PersonalFolderSection";

const PATH = "/personal-space";
let stubs: ReturnType<typeof installDomStubs>;
beforeEach(() => {
  stubs = installDomStubs();
  stubs.setDesktop(true);
  respondShellUser();
});
afterEach(() => stubs.restore());

it("#420 2-8 AC-2・AC-6: 狭い画面でキーボードから区画の開閉と登録の操作ができる", async () => {
  stubs.setDesktop(false);
  const card = channelPersonalItem();
  mockPersonalLists({ items: () => itemList([card]) });
  const client = new QueryClient();
  const user = userEvent.setup();
  const onRemove = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PersonalFolderSection
          folder={null}
          userId={personalId(42)}
          unfiledCount={1}
          onRename={vi.fn()}
          onDelete={vi.fn()}
          onMove={vi.fn()}
          onRemove={onRemove}
          busy={false}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const toggle = screen.getByRole("button", { name: /フォルダなし/ });
  await screen.findByRole("link", { name: /個人のチャンネル/ });
  await user.tab();
  expect(document.activeElement).toBe(toggle);
  await user.keyboard("{Enter}");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.textContent).toContain("開く");
  expect(screen.queryByRole("link", { name: /個人のチャンネル/ })).toBeNull();

  await user.keyboard("{Enter}");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.textContent).toContain("閉じる");
  const link = await screen.findByRole("link", { name: /個人のチャンネル/ });
  await user.tab();
  expect(document.activeElement).toBe(link);
  await user.tab();
  const actions = screen.getByRole("button", {
    name: /個人のチャンネルの操作/,
  });
  expect(document.activeElement).toBe(actions);
  expect(screen.queryByRole("button", { name: "登録を解除" })).toBeNull();
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu");
  const first = within(menu).getByRole("menuitem", {
    name: "フォルダを変える",
  });
  await waitFor(() => expect(document.activeElement).toBe(first));
  await user.keyboard("{ArrowDown}{Enter}");
  expect(onRemove).toHaveBeenCalledWith(card.itemId);
});

it("#420 2-8 AC-2: 読み込みとエラーを空の一覧と区別し、再試行できる", async () => {
  const response = deferredPersonalResponse();
  let calls = 0;
  mockPersonalLists({
    folders: () => (++calls === 1 ? response.promise : folderList()),
  });
  const { user } = renderApp(PATH);
  await screen.findByText("フォルダを読み込み中です");
  response.release(
    HttpResponse.json(
      { code: "INTERNAL_ERROR", message: "テスト用の失敗" },
      { status: 500 },
    ),
  );
  expect(document.body.contains(await screen.findByRole("alert"))).toBe(true);
  expect(screen.queryByText(/まだ登録したものがありません/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "再試行" }));
  expect(
    document.body.contains(
      await screen.findByText(/まだ登録したものがありません/),
    ),
  ).toBe(true);
});

it("#420 2-8 AC-2・AC-3・AC-6: 応答順で空のフォルダを描き、見られない登録に元のリンクを出さない", async () => {
  const ids = [personalId(2), personalId(3)] as const;
  const calls: string[] = [];
  const available = channelPersonalItem();
  const hidden = ["deleted", "inaccessible", "archived"].map(
    (sourceStatus, index) => ({
      ...available,
      itemId: personalId(11 + index),
      sourceStatus,
      display: null,
      destination: null,
    }),
  );
  mockPersonalLists({
    folders: () =>
      folderList(
        [
          { id: ids[0], name: "Z", itemCount: 0 },
          { id: ids[1], name: "A", itemCount: 0 },
        ],
        4,
      ),
    items: (url) => {
      calls.push(url.searchParams.get("folder") ?? "欠落");
      return itemList([available, ...hidden]);
    },
  });
  renderApp(PATH);
  await screen.findByRole("heading", {
    level: 1,
    name: "自分専用の整理スペース",
  });
  const main = screen.getByRole("main");
  expect(
    (
      await within(main).findByRole("link", { name: /個人のチャンネル.*開く/ })
    ).getAttribute("href"),
  ).toBe(`/channels/${available.targetId}`);
  const headings = within(main)
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);
  expect(headings).toEqual([
    expect.stringMatching(/^Z/),
    expect.stringMatching(/^A/),
    expect.stringMatching(/^フォルダなし/),
  ]);
  expect(within(main).getAllByText("登録したものはありません")).toHaveLength(2);
  for (const text of ["削除済み", "閲覧できません", "アーカイブされました"]) {
    const card = within(main).getByText(text).closest("li");
    if (card === null) throw new Error("登録カードが見つかりません");
    expect(within(card).queryByRole("link")).toBeNull();
    expect(
      document.body.contains(
        within(card).getByRole("button", { name: /登録を解除/ }),
      ),
    ).toBe(true);
  }
  expect(calls).toEqual(["none"]);
});

it("#420 S-33: 広い画面のボタンは表示文言のまま登録とフォルダを名前で区別できる", async () => {
  const folder = { id: personalId(10), name: "整理先", itemCount: 2 };
  const first = channelPersonalItem("最初のチャンネル", folder.id);
  const second = {
    ...channelPersonalItem("別のチャンネル", folder.id),
    itemId: personalId(30),
  };
  mockPersonalLists({
    folders: () => folderList([folder]),
    items: () => itemList([first, second]),
  });
  renderApp(PATH);
  const section = within(
    await screen.findByRole("region", { name: folder.name }),
  );
  await section.findByRole("link", { name: /別のチャンネル/ });
  for (const item of [first, second]) {
    for (const action of ["フォルダを変える", "登録を解除"]) {
      expect(
        section.getByRole("button", { name: `${item.display.name}の${action}` })
          .textContent,
      ).toBe(action);
    }
  }
  for (const action of ["名前を変更", "フォルダを削除"]) {
    expect(
      section.getByRole("button", { name: `${folder.name}の${action}` })
        .textContent,
    ).toBe(action);
  }
});

it.each([
  ["deleted", "削除済みのチャンネル"],
  ["inaccessible", "閲覧できないチャンネル"],
  ["archived", "アーカイブ済みのチャンネル"],
])(
  "#420 S-33: %s の登録のボタン名には状態と種類だけを使う",
  async (sourceStatus, subject) => {
    const item = channelPersonalItem("表示できない試験用の名前");
    mockPersonalLists({
      folders: () => folderList([], 1),
      items: () =>
        itemList([{ ...item, sourceStatus, display: null, destination: null }]),
    });
    renderApp(PATH);
    const section = within(
      await screen.findByRole("region", { name: "フォルダなし" }),
    );
    for (const action of ["フォルダを変える", "登録を解除"]) {
      expect(
        (await section.findByRole("button", { name: `${subject}の${action}` }))
          .textContent,
      ).toBe(action);
    }
    expect(
      section.queryByRole("button", { name: /表示できない試験用の名前/ }),
    ).toBeNull();
  },
);

it("#420 2-8 AC-2: 作成の入力エラーを名前欄に表示し、送信中の多重送信を防ぐ", async () => {
  mockPersonalLists();
  const pending = deferredPersonalResponse();
  let attempts = 0;
  server.use(
    http.post(PERSONAL_FOLDERS, () => {
      attempts++;
      return pending.promise;
    }),
  );
  const { user } = renderApp(PATH);
  await user.click(
    await screen.findByRole("button", { name: "フォルダを作成" }),
  );
  const dialog = within(screen.getByRole("dialog"));
  const name = dialog.getByRole("textbox", { name: "名前" });
  const save = dialog.getByRole("button", { name: /作成|保存/ });
  await user.click(save);
  expect(attempts).toBe(0);
  await user.type(name, "あ".repeat(51));
  await user.click(save);
  expect(attempts).toBe(0);
  await user.clear(name);
  await user.type(name, "確認待ち");
  await user.click(save);
  await waitFor(() => expect(attempts).toBe(1));
  expect(save.matches(":disabled")).toBe(true);
  pending.release(
    HttpResponse.json(
      { code: "CONFLICT", message: "同じ名前のフォルダがあります" },
      { status: 409 },
    ),
  );
  expect(
    document.body.contains(
      await dialog.findByText("同じ名前のフォルダがあります"),
    ),
  ).toBe(true);
  expect(name.getAttribute("aria-invalid")).toBe("true");
});

it("#420 2-8 AC-2・AC-6: 移動先の次ページを選び、登録解除まで一覧に反映する", async () => {
  const first = personalId(10);
  const second = personalId(20);
  let item: ReturnType<typeof channelPersonalItem> | undefined =
    channelPersonalItem();
  mockPersonalLists({
    folders: (url) =>
      url.searchParams.has("cursor")
        ? folderList(
            [
              {
                id: second,
                name: "後のフォルダ",
                itemCount: Number(item?.folderId === second),
              },
            ],
            null,
          )
        : folderList(
            [
              { id: first, name: "先のフォルダ", itemCount: 0 },
              ...Array.from({ length: 19 }, (_, index) => ({
                id: personalId(100 + index),
                name: `先のフォルダ ${index + 2}`,
                itemCount: 0,
              })),
            ],
            Number(item?.folderId === null),
            "続き",
          ),
    items: (url) =>
      item && url.searchParams.get("folder") === (item.folderId ?? "none")
        ? itemList([item])
        : itemList(),
  });
  server.use(
    http.patch(`${PERSONAL_ITEMS}/:id`, async ({ request }) => {
      const body = (await request.json()) as { folderId: string };
      expect(body).toEqual({ folderId: second });
      item = channelPersonalItem(undefined, second);
      return HttpResponse.json({ itemId: item.itemId, folderId: second });
    }),
    http.delete(`${PERSONAL_ITEMS}/:id`, () => {
      item = undefined;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = renderApp(PATH);
  await user.click(
    await screen.findByRole("button", { name: /フォルダを変える$/ }),
  );
  const dialog = within(screen.getByRole("dialog"));
  const group = within(dialog.getByRole("radiogroup", { name: "移動先" }));
  expect(group.getAllByRole("radio")).toHaveLength(21);
  expect(group.queryByRole("button", { name: "さらに表示" })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "さらに表示" }));
  await user.click(await group.findByRole("radio", { name: "後のフォルダ" }));
  await user.click(dialog.getByRole("button", { name: "移動する" }));
  await screen.findByText("移動しました");
  await user.click(screen.getByRole("button", { name: "さらに表示" }));
  await user.click(await screen.findByRole("button", { name: /登録を解除$/ }));
  expect(
    document.body.contains(await screen.findByText("登録を解除しました")),
  ).toBe(true);
  expect(
    screen.queryByRole("link", { name: /個人のチャンネル.*開く/ }),
  ).toBeNull();
});
