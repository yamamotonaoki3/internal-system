// #418：2-7 の S-32 を、利用者の操作と HTTP の境界で確かめる。API は MSW の架空の応答だけを使う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChannelFolderAccessGuard, ChannelFolderManager } from ".";
import { ManagementAccessLostNotice } from "../management-access";
import { installDomStubs, type DomStubs } from "../../test/app-shell-harness";
import {
  FOLDER_ADMIN,
  FOLDER_DEPARTMENT,
  FOLDER_PERMISSION,
  OTHER_FOLDER_DEPARTMENT,
  channelFolder,
  deferredFolderResponse,
  folderChannel,
  folderFailure,
  folderId,
  folderName,
  folderPage,
  folderSession,
  literalFolderInput,
  respondFolderDepartments,
  respondFolderLists,
  respondFolderProfile,
  respondFolderSession,
  respondFolderWrites,
} from "../../test/channel-folder-handlers";
import { server } from "../../test/server";

type User = ReturnType<typeof userEvent.setup>;
let stubs: DomStubs;
const DEPARTMENT_PATH = `/api/departments/${FOLDER_DEPARTMENT.id}/channel-folders`;

function CurrentLocation() {
  const location = useLocation();
  return (
    <output data-testid="folder-location">
      {location.pathname}
      {location.search}
    </output>
  );
}

function renderManager(path = "/channel-folders") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/channel-folders"
            element={
              <ChannelFolderAccessGuard
                fallback={<p role="alert">この画面を使う権限がありません</p>}
              >
                <ChannelFolderManager />
              </ChannelFolderAccessGuard>
            }
          />
          <Route path="/" element={<ManagementAccessLostNotice />} />
        </Routes>
        <CurrentLocation />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user, client };
}

const findFolder = (name: string) =>
  screen.findByRole("region", { name: `フォルダ「${name}」` });
const folderRegions = () =>
  screen.queryAllByRole("region", { name: /^フォルダ「/ });
const noContent = () => new HttpResponse(null, { status: 204 });

async function openCreate(user: User) {
  await user.click(
    await screen.findByRole("button", { name: "フォルダを作成" }),
  );
  return screen.findByRole("dialog", { name: "フォルダを作成" });
}

async function openRename(user: User, name = folderName(1)) {
  await user.click(
    await screen.findByRole("button", {
      name: `フォルダ「${name}」の名前を変更`,
    }),
  );
  return screen.findByRole("dialog", {
    name: `フォルダ「${name}」の名前を変更`,
  });
}

async function openPut(user: User) {
  await user.click(
    await screen.findByRole("button", { name: "チャンネルをフォルダに入れる" }),
  );
  return screen.findByRole("dialog", { name: "チャンネルをフォルダに入れる" });
}

async function enterName(user: User, dialog: HTMLElement, name: string) {
  const input = within(dialog).getByRole<HTMLInputElement>("textbox", {
    name: "フォルダ名",
  });
  await user.clear(input);
  await user.type(input, literalFolderInput(name));
  return input;
}

async function expectNameError(dialog: HTMLElement, message: string) {
  const error = await within(dialog).findByText(message);
  const input = within(dialog).getByRole("textbox", { name: "フォルダ名" });
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(error.id).not.toBe("");
  expect(input.getAttribute("aria-describedby")?.split(/\s+/)).toContain(
    error.id,
  );
}

async function tabTo(user: User, element: HTMLElement) {
  for (let count = 0; count < 80; count += 1) {
    if (document.activeElement === element) return;
    await user.tab();
  }
  throw new Error("キーボードで対象に移動できませんでした");
}

async function expectSaved() {
  await waitFor(() =>
    expect(
      screen.getAllByRole("status").map((status) => status.textContent),
    ).toContain("保存しました"),
  );
}

async function expandFolder(user: User, region: HTMLElement) {
  const heading = within(region).getByRole("heading");
  const toggle = within(heading).getByRole("button");
  if (toggle.getAttribute("aria-expanded") === "false") {
    await tabTo(user, toggle);
    await user.keyboard("{Enter}");
  }
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  return { heading, toggle };
}

async function openRowMenu(user: User, name: string) {
  const button = await screen.findByRole("button", { name });
  await tabTo(user, button);
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu", { name });
  const items = within(menu).getAllByRole("menuitem");
  expect(button.getAttribute("aria-haspopup")).toBe("menu");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(button.textContent?.trim()).toMatch(/^(…|⋯|\.\.\.)$/);
  await waitFor(() => expect(document.activeElement).toBe(items[0]));
  return { button, menu, items };
}

async function selectMenuItem(user: User, menu: HTMLElement, name: string) {
  const items = within(menu).getAllByRole("menuitem");
  const index = items.indexOf(within(menu).getByRole("menuitem", { name }));
  for (let step = 0; step < index; step += 1)
    await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(items[index]);
  await user.keyboard("{Enter}");
}

beforeEach(() => {
  stubs = installDomStubs();
  stubs.setDesktop(true);
  respondFolderSession();
  respondFolderProfile();
});
afterEach(() => stubs.restore());

it("#440 AC-3 取り直しが 500 になっても共通フォルダの編集中の名前を保ち、回復で知らせを消す", async () => {
  const notice = "最新の状態を取得できませんでした。自動で取り直します";
  respondFolderLists(() => folderPage([channelFolder(1)]));
  const { user, client } = renderManager();
  const dialog = await openRename(user);
  const input = await enterName(user, dialog, "[UNIT_TEST]編集中の名前");
  const expectInput = () => {
    const current = screen.getByRole("dialog", {
      name: `フォルダ「${folderName(1)}」の名前を変更`,
    });
    expect(current).toBe(dialog);
    const form = within(current);
    expect(form.getByRole("textbox", { name: "フォルダ名" })).toBe(input);
    expect(input.value).toBe("[UNIT_TEST]編集中の名前");
    expect(form.getByRole("button", { name: "保存" })).toHaveProperty(
      "disabled",
      false,
    );
  };
  const refetch = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: ["profile", "me"], exact: true });
    });
  server.use(
    http.get("/api/me/profile", () =>
      folderFailure(500, "[UNIT_TEST]プロフィール取得に失敗"),
    ),
  );
  await refetch();
  expect((await screen.findByText(notice)).getAttribute("role")).toBe("status");
  expectInput();

  respondFolderProfile();
  await refetch();
  await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
  expectInput();
});

describe("#418 2-7 AC-2・AC-5・AC-6: FE-02 一覧の4つの状態", () => {
  it("#418 2-7 AC-2: S-32 読み込み中は空の表示と区別し、選んだ部署へ view=manage で取得する", async () => {
    const gate = deferredFolderResponse();
    const calls = respondFolderLists(async () => {
      await gate.promise;
      return folderPage([channelFolder(1)]);
    });
    renderManager();
    try {
      expect(await screen.findByText("読み込み中です")).toBeTruthy();
      expect(screen.queryByText("チャンネルがありません")).toBeNull();
      expect(screen.queryByText("フォルダはまだありません")).toBeNull();
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0]?.pathname).toBe(DEPARTMENT_PATH);
      expect(calls[0]?.searchParams.get("view")).toBe("manage");
    } finally {
      gate.release();
    }
    await findFolder(folderName(1));
  });

  it("#418 2-7 AC-2・AC-5・AC-6: FE-02 APIの順にフォルダ・中のチャンネル・フォルダなしを表示し、空のフォルダも残す", async () => {
    const publicChannel = folderChannel(1, { joined: false });
    const privateChannel = folderChannel(2, {
      visibility: "private",
      joined: false,
    });
    const unfiled = folderChannel(3);
    respondFolderLists(() =>
      folderPage(
        [
          channelFolder(1, {
            sortOrder: 10,
            channels: [publicChannel, privateChannel],
          }),
          channelFolder(2, { sortOrder: 20 }),
        ],
        [unfiled],
      ),
    );
    renderManager();
    const first = await findFolder(folderName(1));
    expect(within(first).getByText(publicChannel.name)).toBeTruthy();
    expect(within(first).getByText(privateChannel.name)).toBeTruthy();
    const second = await findFolder(folderName(2));
    expect(within(second).getByText("チャンネルがありません")).toBeTruthy();
    expect(
      folderRegions().map(
        (region) => within(region).getByRole("heading").textContent,
      ),
    ).toEqual([folderName(1), folderName(2)]);
    const unfiledRegion = screen.getByRole("region", { name: "フォルダなし" });
    expect(within(unfiledRegion).getByText(unfiled.name)).toBeTruthy();
    expect(within(unfiledRegion).queryByText(publicChannel.name)).toBeNull();
  });

  it("#418 2-7 AC-5: S-32 フォルダもチャンネルも0件なら「フォルダはまだありません」と作成の入口を出す", async () => {
    respondFolderLists();
    renderManager();
    expect(await screen.findByText("チャンネルがありません")).toBeTruthy();
    expect(await screen.findByText("フォルダはまだありません")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "フォルダを作成" })
        .disabled,
    ).toBe(false);
    expect(folderRegions()).toHaveLength(0);
  });

  it("#418 2-7 AC-5: S-32 フォルダなしにチャンネルがあってもフォルダ0件の案内と作成ボタンを出す", async () => {
    const channel = folderChannel(1);
    respondFolderLists(() => folderPage([], [channel]));
    renderManager();
    expect(await screen.findByText("フォルダはまだありません")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "フォルダを作成" })
        .disabled,
    ).toBe(false);
    expect(
      within(screen.getByRole("region", { name: "フォルダなし" })).getByText(
        channel.name,
      ),
    ).toBeTruthy();
  });

  it("#418 2-7 AC-3・AC-5・AC-7: S-32 見える範囲と空フォルダ・削除後の注意を要件どおりに表示する", async () => {
    respondFolderLists(() => folderPage([channelFolder(1)]));
    renderManager();
    await findFolder(folderName(1));
    expect(
      screen.getByText(
        "フォルダに入れても、参加していない非公開チャンネルは、見えるようになりません（公開チャンネルは参加していなくても閲覧できます）",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "空のフォルダも表示されます。フォルダ削除後もチャンネルは残り「フォルダなし」に移ります",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("フォルダはまだありません")).toBeNull();
    expect(screen.queryByText("保存しました")).toBeNull();
  });

  it("#418 2-7 AC-2: S-32 一覧の失敗を空として扱わず、再読み込みで回復する", async () => {
    const calls = respondFolderLists((_url, call) =>
      call === 1
        ? HttpResponse.json(
            { code: "INTERNAL_ERROR", message: "エラーが発生しました" },
            { status: 500 },
          )
        : folderPage([channelFolder(1)]),
    );
    const { user } = renderManager();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("エラー");
    expect(screen.queryByText("チャンネルがありません")).toBeNull();
    expect(screen.queryByText("フォルダはまだありません")).toBeNull();
    await user.click(screen.getByRole("button", { name: "再読み込み" }));
    await findFolder(folderName(1));
    expect(calls).toHaveLength(2);
  });
});

describe("#418 2-7 AC-1・AC-4・AC-7・AC-8: FE-03 更新の即時反映", () => {
  it("#418 2-7 AC-1・AC-8: S-32 作成は部署へ名前だけをPOSTし、201の後は一覧と「保存しました」を再認証なしで表示する", async () => {
    const name = "[UNIT_TEST_418]新規";
    let current = folderPage();
    const reads = respondFolderLists(() => current);
    const writes = respondFolderWrites(() => {
      current = folderPage([channelFolder(1, { name })]);
      return HttpResponse.json(channelFolder(1, { name }), { status: 201 });
    });
    const { user } = renderManager();
    const dialog = await openCreate(user);
    await enterName(user, dialog, name);
    await user.click(within(dialog).getByRole("button", { name: "作成" }));
    await findFolder(name);
    await expectSaved();
    expect(writes).toEqual([
      { method: "POST", path: DEPARTMENT_PATH, body: { name } },
    ]);
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
  });

  it("#418 2-7 AC-1・AC-8: S-32 改名は開いた版をPATCHし、200の後に新しい名前と「保存しました」を表示する", async () => {
    const name = "[UNIT_TEST_418]改名後";
    let current = folderPage([channelFolder(1)]);
    const reads = respondFolderLists(() => current);
    const writes = respondFolderWrites(() => {
      current = folderPage([channelFolder(1, { name, version: 4 })]);
      return HttpResponse.json(channelFolder(1, { name, version: 4 }));
    });
    const { user } = renderManager();
    const dialog = await openRename(user);
    await enterName(user, dialog, name);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await findFolder(name);
    await expectSaved();
    expect(
      screen.queryByRole("region", { name: `フォルダ「${folderName(1)}」` }),
    ).toBeNull();
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: `/api/channel-folders/${folderId(1)}`,
        body: { name, version: 3 },
      },
    ]);
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
  });

  it("#418 2-7 AC-7・AC-8: S-32 削除の取消では残り、確定204の後はチャンネルを残して「保存しました」を表示する", async () => {
    const channel = folderChannel(1);
    let current = folderPage([channelFolder(1, { channels: [channel] })]);
    const reads = respondFolderLists(() => current);
    const writes = respondFolderWrites(() => {
      current = folderPage([], [channel]);
      return noContent();
    });
    const { user } = renderManager();
    const name = `フォルダ「${folderName(1)}」を削除`;
    await user.click(await screen.findByRole("button", { name }));
    let dialog = await screen.findByRole("dialog", { name });
    expect(writes).toHaveLength(0);
    await user.click(
      within(dialog).getByRole("button", { name: "キャンセル" }),
    );
    expect(writes).toHaveLength(0);
    expect(await findFolder(folderName(1))).toBeTruthy();
    expect(screen.queryByText("保存しました")).toBeNull();
    await user.click(screen.getByRole("button", { name }));
    dialog = await screen.findByRole("dialog", { name });
    await user.click(within(dialog).getByRole("button", { name: "削除する" }));
    const unfiled = await screen.findByRole("region", { name: "フォルダなし" });
    await within(unfiled).findByText(channel.name);
    await expectSaved();
    expect(
      screen.queryByRole("region", { name: `フォルダ「${folderName(1)}」` }),
    ).toBeNull();
    expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
      { method: "DELETE", path: `/api/channel-folders/${folderId(1)}` },
    ]);
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
  });

  it.each([false, true])(
    "#418 2-7 AC-4・AC-8: S-32 所属済み=$0 のチャンネルをPUTで入れ、移動先への反映と「保存しました」を表示する",
    async (alreadyFiled) => {
      const channel = folderChannel(1);
      let current = folderPage(
        [
          channelFolder(1, { channels: alreadyFiled ? [channel] : [] }),
          channelFolder(2),
        ],
        alreadyFiled ? [] : [channel],
      );
      const reads = respondFolderLists(() => current);
      const writes = respondFolderWrites(() => {
        current = folderPage([
          channelFolder(1),
          channelFolder(2, { channels: [channel] }),
        ]);
        return noContent();
      });
      const { user } = renderManager();
      const dialog = await openPut(user);
      await user.selectOptions(
        within(dialog).getByLabelText("チャンネル"),
        channel.id,
      );
      await user.selectOptions(
        within(dialog).getByLabelText("フォルダ"),
        folderId(2),
      );
      await user.click(within(dialog).getByRole("button", { name: "入れる" }));
      await waitFor(() =>
        expect(
          within(
            screen.getByRole("region", {
              name: `フォルダ「${folderName(2)}」`,
            }),
          ).queryByText(channel.name),
        ).not.toBeNull(),
      );
      expect(
        within(await findFolder(folderName(1))).queryByText(channel.name),
      ).toBeNull();
      expect(
        within(
          screen.getByRole("region", { name: "フォルダなし" }),
        ).queryByText(channel.name),
      ).toBeNull();
      expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
        {
          method: "PUT",
          path: `/api/channel-folders/${folderId(2)}/channels/${channel.id}`,
        },
      ]);
      expect(reads.length).toBeGreaterThanOrEqual(2);
      await expectSaved();
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    },
  );

  it("#418 2-7 AC-4・AC-5・AC-8: S-32 外す操作は所属だけをDELETEし、204の後にフォルダなしと「保存しました」を表示する", async () => {
    const channel = folderChannel(1);
    let current = folderPage([channelFolder(1, { channels: [channel] })]);
    const reads = respondFolderLists(() => current);
    const writes = respondFolderWrites(() => {
      current = folderPage([channelFolder(1)], [channel]);
      return noContent();
    });
    const { user } = renderManager();
    await user.click(
      await screen.findByRole("button", {
        name: `チャンネル「${channel.name}」をフォルダ「${folderName(1)}」から外す`,
      }),
    );
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("region", { name: "フォルダなし" }),
        ).queryByText(channel.name),
      ).not.toBeNull(),
    );
    expect(
      within(await findFolder(folderName(1))).queryByText(channel.name),
    ).toBeNull();
    expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
      {
        method: "DELETE",
        path: `/api/channel-folders/${folderId(1)}/channels/${channel.id}`,
      },
    ]);
    expect(reads.length).toBeGreaterThanOrEqual(2);
    await expectSaved();
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
  });
});

describe("#418 2-7 AC-9: FE-04 名前と競合", () => {
  it.each([
    "",
    "  ",
    "　",
    "[UNIT_TEST_418]" + "あ".repeat(36),
    "[UNIT_TEST_418]" + "😀".repeat(18),
  ])(
    "#418 2-7 AC-9: FE-04 空白除去後の空・UTF-16で51文字の名前(%s)はAPIを呼ばない",
    async (name) => {
      respondFolderLists();
      const writes = respondFolderWrites(() =>
        HttpResponse.json(channelFolder(1), { status: 201 }),
      );
      const { user } = renderManager();
      const dialog = await openCreate(user);
      if (name !== "") await enterName(user, dialog, name);
      await user.click(within(dialog).getByRole("button", { name: "作成" }));
      const input = within(dialog).getByLabelText("フォルダ名");
      await waitFor(() =>
        expect(input.getAttribute("aria-invalid")).toBe("true"),
      );
      const describedBy = input.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(
        (describedBy ?? "")
          .split(/\s+/)
          .some((id) =>
            /\S/.test(document.getElementById(id)?.textContent ?? ""),
          ),
      ).toBe(true);
      expect(writes).toHaveLength(0);
    },
  );

  it.each([
    "[UNIT_TEST_418]" + "あ".repeat(35),
    "[UNIT_TEST_418]" + "😀".repeat(17) + "あ",
  ])(
    "#418 2-7 AC-9: FE-04 全角を含む前後空白を除き、UTF-16で50文字の名前(%s)を送れる",
    async (name) => {
      let current = folderPage();
      respondFolderLists(() => current);
      const writes = respondFolderWrites(() => {
        current = folderPage([channelFolder(1, { name })]);
        return HttpResponse.json(channelFolder(1, { name }), { status: 201 });
      });
      const { user } = renderManager();
      const dialog = await openCreate(user);
      await enterName(user, dialog, `　 ${name} 　`);
      await user.click(within(dialog).getByRole("button", { name: "作成" }));
      await findFolder(name);
      expect(writes[0]?.body).toEqual({ name });
    },
  );

  it.each(["作成", "改名"])(
    "#418 2-7 AC-9: FE-04 %s の409重複は名前欄に表示し、入力を保持する",
    async (operation) => {
      respondFolderLists(() => folderPage([channelFolder(1)]));
      respondFolderWrites(() =>
        folderFailure(409, "同じ名前のフォルダがあります"),
      );
      const { user } = renderManager();
      const dialog =
        operation === "作成" ? await openCreate(user) : await openRename(user);
      const name = "[UNIT_TEST_418]重複候補";
      const input = await enterName(user, dialog, name);
      await user.click(
        within(dialog).getByRole("button", {
          name: operation === "作成" ? "作成" : "保存",
        }),
      );
      await expectNameError(dialog, "同じ名前のフォルダがあります");
      expect(input.value).toBe(name);
    },
  );

  it("#418 2-7 AC-9: FE-04 422のfieldsにnameがあれば名前欄のエラーに結び付け、入力を保持する", async () => {
    respondFolderLists();
    respondFolderWrites(() =>
      folderFailure(422, "フォルダ名を確認してください", ["name"]),
    );
    const { user } = renderManager();
    const dialog = await openCreate(user);
    const input = await enterName(user, dialog, "[UNIT_TEST_418]入力中");
    await user.click(within(dialog).getByRole("button", { name: "作成" }));
    await expectNameError(dialog, "フォルダ名を確認してください");
    expect(input.value).toBe("[UNIT_TEST_418]入力中");
  });

  it.each(["作成", "改名"])(
    "#418 2-7 AC-9: S-32 %s の送信中は名前欄と送信を無効にし、二重送信せず成功の案内を出さない",
    async (operation) => {
      const gate = deferredFolderResponse();
      let current =
        operation === "作成" ? folderPage() : folderPage([channelFolder(1)]);
      respondFolderLists(() => current);
      const writes = respondFolderWrites(async () => {
        await gate.promise;
        const saved = channelFolder(1, {
          name: "[UNIT_TEST_418]送信後",
          version: operation === "作成" ? 1 : 4,
        });
        current = folderPage([saved]);
        return HttpResponse.json(saved, {
          status: operation === "作成" ? 201 : 200,
        });
      });
      const { user } = renderManager();
      const dialog =
        operation === "作成" ? await openCreate(user) : await openRename(user);
      const input = await enterName(user, dialog, "[UNIT_TEST_418]送信後");
      const submit = within(dialog).getByRole<HTMLButtonElement>("button", {
        name: operation === "作成" ? "作成" : "保存",
      });
      try {
        await user.click(submit);
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(submit.disabled).toBe(true);
        expect(input.disabled).toBe(true);
        expect(screen.queryByText("保存しました")).toBeNull();
        await user.click(submit);
        expect(writes).toHaveLength(1);
      } finally {
        gate.release();
      }
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await findFolder("[UNIT_TEST_418]送信後");
    },
  );

  it("#418 2-7 AC-1・AC-9: FE-04 版409は入力を保ち、明示的な最新の読み込み後は新しい版で保存する", async () => {
    const latestName = "[UNIT_TEST_418]他の変更";
    let current = folderPage([channelFolder(1)]);
    const reads = respondFolderLists(() => current);
    let attempt = 0;
    const writes = respondFolderWrites(() => {
      attempt += 1;
      if (attempt === 1) {
        current = folderPage([
          channelFolder(1, { name: latestName, version: 7 }),
        ]);
        return folderFailure(
          409,
          "ほかの人が先に変更しました。読み込み直してください",
        );
      }
      current = folderPage([
        channelFolder(1, { name: "[UNIT_TEST_418]保存後", version: 8 }),
      ]);
      return HttpResponse.json(current.items[0]);
    });
    const { user } = renderManager();
    const dialog = await openRename(user);
    const input = await enterName(user, dialog, "[UNIT_TEST_418]自分の入力");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await within(dialog).findByText(
      "ほかの人が先に変更しました。読み込み直してください",
    );
    expect(input.value).toBe("[UNIT_TEST_418]自分の入力");
    const before = reads.length;
    await user.click(
      within(dialog).getByRole("button", { name: "最新の内容を読み込む" }),
    );
    await waitFor(() => expect(input.value).toBe(latestName));
    expect(reads.length).toBeGreaterThan(before);
    await enterName(user, dialog, "[UNIT_TEST_418]保存後");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await findFolder("[UNIT_TEST_418]保存後");
    expect(writes).toHaveLength(2);
    expect(writes[0]?.body).toEqual({
      name: "[UNIT_TEST_418]自分の入力",
      version: 3,
    });
    expect(writes[1]?.body).toEqual({
      name: "[UNIT_TEST_418]保存後",
      version: 7,
    });
  });
});

describe("#418 2-7 AC-1: FE-05 管理対象の資格", () => {
  it("#418 2-7 AC-1・#506 AC-1: S-32 利用中の一覧再取得が403で資格が無ければ、中身を消してホームで知らせる", async () => {
    let permissions = [FOLDER_PERMISSION];
    server.use(
      http.get("/api/auth/session", () =>
        HttpResponse.json(folderSession(permissions)),
      ),
    );
    respondFolderLists((_url, call) => {
      if (call !== 2) return folderPage([channelFolder(1)]);
      permissions = [];
      return folderFailure(403, "この操作を行う権限がありません");
    });
    const { client } = renderManager();
    await findFolder(folderName(1));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["channel-folders"] });
    });
    // 場所の表示（output）も role=status のため、文で待つ
    expect(
      await screen.findByText(
        "共通フォルダを管理する権限がなくなったため、ホームに移りました。",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(folderName(1))).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "ページが見つかりません" }),
    ).toBeNull();
    expect(screen.queryByText("保存しました")).toBeNull();
  });

  it("#418 2-7 AC-1・#506 AC-3: S-32 一覧の取り直しが500ならサーバーの案内を出し、ページなしにせず再読み込みできる", async () => {
    const message = "一時的に読み込めません";
    const reads = respondFolderLists((_url, call) =>
      call === 2 ? folderFailure(500, message) : folderPage([channelFolder(1)]),
    );
    const { user, client } = renderManager();
    await findFolder(folderName(1));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["channel-folders"] });
    });
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(
      screen.queryByRole("heading", { name: "ページが見つかりません" }),
    ).toBeNull();
    expect(screen.queryByText("保存しました")).toBeNull();
    await user.click(screen.getByRole("button", { name: "再読み込み" }));
    await findFolder(folderName(1));
    expect(reads).toHaveLength(3);
  });

  it("#418 2-7 AC-1・AC-9: S-32 利用中の改名が403ならダイアログでサーバーの案内を出し、入力を保って成功にしない", async () => {
    respondFolderLists(() => folderPage([channelFolder(1)]));
    const writes = respondFolderWrites(() =>
      folderFailure(403, "この操作を行う権限がありません"),
    );
    const { user } = renderManager();
    const dialog = await openRename(user);
    const input = await enterName(
      user,
      dialog,
      "[UNIT_TEST_418]権限喪失時の入力",
    );
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "この操作を行う権限がありません",
    );
    expect(
      screen.getByRole("dialog", {
        name: `フォルダ「${folderName(1)}」の名前を変更`,
      }),
    ).toBe(dialog);
    expect(input.value).toBe("[UNIT_TEST_418]権限喪失時の入力");
    expect(
      screen.queryByRole("heading", { name: "ページが見つかりません" }),
    ).toBeNull();
    expect(screen.queryByText("保存しました")).toBeNull();
    expect(writes).toHaveLength(1);
  });
  it("#418 2-7 AC-1: FE-05 所属部署オーナーは自部署だけを選べ、会社直属・全体部署一覧を一度も要求しない", async () => {
    const departments = respondFolderDepartments();
    const reads = respondFolderLists(() => folderPage([channelFolder(1)]));
    renderManager();
    await findFolder(folderName(1));
    const scope = screen.getByRole("combobox", {
      name: "管理対象",
    });
    if (!(scope instanceof HTMLSelectElement))
      throw new Error("管理対象の欄が select ではありません");
    expect([...scope.options].map((option) => option.textContent)).toEqual([
      FOLDER_DEPARTMENT.name,
    ]);
    expect(reads.map((url) => url.pathname)).toEqual([DEPARTMENT_PATH]);
    expect(
      reads.every((url) => url.searchParams.get("view") === "manage"),
    ).toBe(true);
    expect(departments).toHaveLength(0);
  });

  it.each(["company", OTHER_FOLDER_DEPARTMENT.id])(
    "#418 2-7 AC-1: FE-05 オーナーのURLに範囲外scope=%sがあっても自部署だけへ取得する",
    async (scope) => {
      const departments = respondFolderDepartments();
      const reads = respondFolderLists(() => folderPage([channelFolder(1)]));
      renderManager(`/channel-folders?scope=${scope}`);
      await findFolder(folderName(1));
      expect(reads.map((url) => url.pathname)).toEqual([DEPARTMENT_PATH]);
      expect(departments).toHaveLength(0);
      expect(screen.getByTestId("folder-location").textContent).toContain(
        `scope=${FOLDER_DEPARTMENT.id}`,
      );
    },
  );

  it("#418 2-7 AC-1: FE-05 自部署がない人は会社の管理資格を探らず、権限なしを表示する", async () => {
    respondFolderProfile(null);
    const departments = respondFolderDepartments();
    const reads = respondFolderLists();
    renderManager();
    expect(
      await screen.findByText("この画面を使う権限がありません"),
    ).toBeTruthy();
    expect(reads).toHaveLength(0);
    expect(departments).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "フォルダを作成" })).toBeNull();
  });

  it("#418 2-7 AC-1: S-32 canManage=falseは権限なしを表示し、操作と名前を出さない", async () => {
    respondFolderLists(() =>
      folderPage([channelFolder(1)], [], { canManage: false }),
    );
    renderManager();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "この画面を使う権限がありません",
    );
    expect(
      screen.queryByRole("heading", { name: "ページが見つかりません" }),
    ).toBeNull();
    expect(screen.queryByText(folderName(1))).toBeNull();
    expect(screen.queryByRole("button", { name: "フォルダを作成" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "チャンネルをフォルダに入れる" }),
    ).toBeNull();
  });

  it("#418 2-7 AC-1・#506 AC-1: S-32 初回の403で資格が無ければ、操作と名前を出さずホームで知らせる", async () => {
    let permissions = [FOLDER_PERMISSION];
    server.use(
      http.get("/api/auth/session", () =>
        HttpResponse.json(folderSession(permissions)),
      ),
    );
    respondFolderLists(() => {
      permissions = [];
      return folderFailure(403, "この操作はできません");
    });
    renderManager();
    // 場所の表示（output）も role=status のため、文で待つ
    expect(
      await screen.findByText(
        "共通フォルダを管理する権限がなくなったため、ホームに移りました。",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(folderName(1))).toBeNull();
    expect(screen.queryByRole("button", { name: "フォルダを作成" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "チャンネルをフォルダに入れる" }),
    ).toBeNull();
  });

  it("#418 2-7 AC-1: FE-05 全体管理者は会社直属と全ページの全部署を選べ、無効部署に（無効）を付ける", async () => {
    respondFolderSession(
      [FOLDER_PERMISSION, "perm.workspace.create"],
      FOLDER_ADMIN,
    );
    respondFolderProfile(FOLDER_DEPARTMENT, FOLDER_ADMIN);
    const inactive = { ...OTHER_FOLDER_DEPARTMENT, isActive: false };
    const departments = respondFolderDepartments((url) =>
      url.searchParams.has("cursor")
        ? { items: [inactive], nextCursor: null }
        : {
            items: [FOLDER_DEPARTMENT],
            nextCursor: "test-418-next-department",
          },
    );
    const reads = respondFolderLists(() => folderPage([channelFolder(1)]));
    const { user } = renderManager();
    await findFolder(folderName(1));
    const scope = await screen.findByRole("combobox", {
      name: "管理対象",
    });
    const scopeSelect = scope;
    if (!(scopeSelect instanceof HTMLSelectElement))
      throw new Error("管理対象の欄が select ではありません");
    await within(scope).findByRole("option", {
      name: `${inactive.name}（無効）`,
    });
    expect(
      [...scopeSelect.options].map((option) => option.textContent),
    ).toEqual(["会社直属", FOLDER_DEPARTMENT.name, `${inactive.name}（無効）`]);
    expect(departments.map((url) => url.searchParams.get("cursor"))).toEqual([
      null,
      "test-418-next-department",
    ]);
    await user.selectOptions(scope, inactive.id);
    await waitFor(() =>
      expect(reads.at(-1)?.pathname).toBe(
        `/api/departments/${inactive.id}/channel-folders`,
      ),
    );
    expect(
      reads.every((url) => url.searchParams.get("view") === "manage"),
    ).toBe(true);
    expect(screen.getByTestId("folder-location").textContent).toContain(
      `scope=${inactive.id}`,
    );
  });

  it("#418 2-7 AC-1: FE-05 全体管理者の部署URLは選択した部署だけで資格確認し、会社直属canManageを分岐に使わない", async () => {
    respondFolderSession(
      [FOLDER_PERMISSION, "perm.workspace.create"],
      FOLDER_ADMIN,
    );
    respondFolderDepartments();
    const reads = respondFolderLists((url) =>
      url.pathname === "/api/company/channel-folders"
        ? folderPage([], [], { canManage: false })
        : folderPage([channelFolder(1)]),
    );
    renderManager(`/channel-folders?scope=${OTHER_FOLDER_DEPARTMENT.id}`);
    await findFolder(folderName(1));
    expect(reads.map((url) => url.pathname)).toEqual([
      `/api/departments/${OTHER_FOLDER_DEPARTMENT.id}/channel-folders`,
    ]);
    const scope = screen.getByRole("combobox", { name: "管理対象" });
    if (!(scope instanceof HTMLSelectElement))
      throw new Error("管理対象の欄が select ではありません");
    expect(scope.value).toBe(OTHER_FOLDER_DEPARTMENT.id);
  });

  it("#418 2-7 AC-1: FE-05 会社直属の資格がなくても全体管理者の部署候補を残し、部署へ切り替えられる", async () => {
    respondFolderSession(
      [FOLDER_PERMISSION, "perm.workspace.create"],
      FOLDER_ADMIN,
    );
    respondFolderDepartments();
    respondFolderLists((url) =>
      url.pathname === "/api/company/channel-folders"
        ? folderPage([], [], { canManage: false })
        : folderPage([channelFolder(1)]),
    );
    const { user } = renderManager();
    await screen.findByText("この画面を使う権限がありません");
    const scope = await screen.findByRole("combobox", { name: "管理対象" });
    await user.selectOptions(scope, OTHER_FOLDER_DEPARTMENT.id);
    await findFolder(folderName(1));
  });

  it("#418 2-7 AC-1: FE-05 利用者IDが未確定の間はフォルダ一覧・全部署一覧を呼ばない", async () => {
    const gate = deferredFolderResponse();
    server.use(
      http.get("/api/auth/session", async () => {
        await gate.promise;
        return HttpResponse.json(folderSession());
      }),
    );
    const reads = respondFolderLists(() => folderPage([channelFolder(1)]));
    const departments = respondFolderDepartments();
    renderManager();
    try {
      expect(await screen.findByText(/確認中です|読み込み中です/)).toBeTruthy();
      expect(reads).toHaveLength(0);
      expect(departments).toHaveLength(0);
    } finally {
      gate.release();
    }
    await findFolder(folderName(1));
  });
});

describe("#418 2-7 AC-2・AC-8: FE-06 キーボードと並び替え", () => {
  it("#418 2-7 AC-2: FE-06 上端の上へ・下端の下へは押せず、対象の名前を読み上げる", async () => {
    respondFolderLists(() => folderPage([channelFolder(1), channelFolder(2)]));
    const writes = respondFolderWrites(() => HttpResponse.json({ items: [] }));
    const { user } = renderManager();
    const up = await screen.findByRole<HTMLButtonElement>("button", {
      name: `フォルダ「${folderName(1)}」を上へ`,
    });
    const down = screen.getByRole<HTMLButtonElement>("button", {
      name: `フォルダ「${folderName(2)}」を下へ`,
    });
    expect(up.disabled).toBe(true);
    expect(down.disabled).toBe(true);
    await user.click(up);
    await user.click(down);
    expect(writes).toHaveLength(0);
  });

  it.each([
    { direction: "up", label: "上へ", focusLabel: "下へ", order: [2, 1, 3] },
    { direction: "down", label: "下へ", focusLabel: "上へ", order: [1, 3, 2] },
  ])(
    "#418 2-7 AC-2・AC-8: S-32 $direction は版を送って再取得し、「保存しました」を表示して端では逆方向へフォーカスを移す",
    async ({ direction, label, focusLabel, order }) => {
      let current = folderPage([
        channelFolder(1),
        channelFolder(2),
        channelFolder(3),
      ]);
      const reads = respondFolderLists(() => current);
      const writes = respondFolderWrites(() => {
        current = folderPage(
          order.map((n, index) =>
            channelFolder(n, { sortOrder: index + 1, version: 4 }),
          ),
        );
        return HttpResponse.json({
          items: current.items.map(({ id, sortOrder, version }) => ({
            id,
            sortOrder,
            version,
          })),
        });
      });
      const { user } = renderManager();
      const move = await screen.findByRole("button", {
        name: `フォルダ「${folderName(2)}」を${label}`,
      });
      await tabTo(user, move);
      await user.keyboard("{Enter}");
      await waitFor(() =>
        expect(
          folderRegions().map(
            (region) => within(region).getByRole("heading").textContent,
          ),
        ).toEqual(order.map(folderName)),
      );
      expect(writes).toEqual([
        {
          method: "POST",
          path: `/api/channel-folders/${folderId(2)}/move`,
          body: { direction, version: 3 },
        },
      ]);
      expect(reads.length).toBeGreaterThanOrEqual(2);
      await expectSaved();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("button", {
            name: `フォルダ「${folderName(2)}」を${focusLabel}`,
          }),
        ),
      );
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    },
  );

  it("#418 2-7 AC-2: FE-06 端でない移動の後は、操作したフォルダの同じ方向のボタンにフォーカスを保つ", async () => {
    let current = folderPage([
      channelFolder(1),
      channelFolder(2),
      channelFolder(3),
      channelFolder(4),
    ]);
    respondFolderLists(() => current);
    respondFolderWrites(() => {
      current = folderPage(
        [1, 3, 2, 4].map((n, index) =>
          channelFolder(n, {
            sortOrder: index + 1,
            version: n === 2 || n === 3 ? 4 : 3,
          }),
        ),
      );
      return HttpResponse.json({
        items: current.items.map(({ id, sortOrder, version }) => ({
          id,
          sortOrder,
          version,
        })),
      });
    });
    const { user } = renderManager();
    const name = `フォルダ「${folderName(2)}」を下へ`;
    const button = await screen.findByRole("button", { name });
    await tabTo(user, button);
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        folderRegions().map(
          (region) => within(region).getByRole("heading").textContent,
        ),
      ).toEqual([folderName(1), folderName(3), folderName(2), folderName(4)]),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name })),
    );
  });

  it("#418 2-7 AC-1・AC-8: FE-06 作成・名前変更・投入・外す・削除はキーボードで入口と確定を操作できる", async () => {
    const channel = folderChannel(1);
    let current = folderPage([], [channel]);
    respondFolderLists(() => current);
    const writes = respondFolderWrites((request) => {
      if (request.method === "POST") {
        current = folderPage([channelFolder(1)], [channel]);
        return HttpResponse.json(channelFolder(1), { status: 201 });
      }
      if (request.method === "PATCH") {
        current = folderPage(
          [channelFolder(1, { name: "[UNIT_TEST_418]変更", version: 4 })],
          [channel],
        );
        return HttpResponse.json(current.items[0]);
      }
      if (request.method === "PUT") {
        current = folderPage([
          channelFolder(1, {
            name: "[UNIT_TEST_418]変更",
            version: 4,
            channels: [channel],
          }),
        ]);
        return noContent();
      }
      current = request.path.includes("/channels/")
        ? folderPage(
            [channelFolder(1, { name: "[UNIT_TEST_418]変更", version: 4 })],
            [channel],
          )
        : folderPage([], [channel]);
      return noContent();
    });
    const { user } = renderManager();
    await tabTo(
      user,
      await screen.findByRole("button", { name: "フォルダを作成" }),
    );
    await user.keyboard("{Enter}");
    let dialog = await screen.findByRole("dialog", { name: "フォルダを作成" });
    await tabTo(user, within(dialog).getByLabelText("フォルダ名"));
    await user.keyboard(literalFolderInput(folderName(1)));
    await tabTo(user, within(dialog).getByRole("button", { name: "作成" }));
    await user.keyboard("{Enter}");
    await findFolder(folderName(1));
    await tabTo(
      user,
      screen.getByRole("button", {
        name: `フォルダ「${folderName(1)}」の名前を変更`,
      }),
    );
    await user.keyboard("{Enter}");
    dialog = await screen.findByRole("dialog", {
      name: `フォルダ「${folderName(1)}」の名前を変更`,
    });
    await tabTo(user, within(dialog).getByLabelText("フォルダ名"));
    await user.keyboard("{Control>}a{/Control}");
    await user.keyboard("[[UNIT_TEST_418]変更");
    await tabTo(user, within(dialog).getByRole("button", { name: "保存" }));
    await user.keyboard("{Enter}");
    await findFolder("[UNIT_TEST_418]変更");
    await tabTo(
      user,
      screen.getByRole("button", { name: "チャンネルをフォルダに入れる" }),
    );
    await user.keyboard("{Enter}");
    dialog = await screen.findByRole("dialog", {
      name: "チャンネルをフォルダに入れる",
    });
    // ネイティブ select のキー操作は実ブラウザの担当。ここでは選択後のアプリの確定操作を確かめる。
    await user.selectOptions(
      within(dialog).getByLabelText("チャンネル"),
      channel.id,
    );
    await user.selectOptions(
      within(dialog).getByLabelText("フォルダ"),
      folderId(1),
    );
    await tabTo(user, within(dialog).getByRole("button", { name: "入れる" }));
    await user.keyboard("{Enter}");
    const remove = await screen.findByRole("button", {
      name: `チャンネル「${channel.name}」をフォルダ「[UNIT_TEST_418]変更」から外す`,
    });
    await tabTo(user, remove);
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("region", { name: "フォルダなし" }),
        ).queryByText(channel.name),
      ).not.toBeNull(),
    );
    await tabTo(
      user,
      screen.getByRole("button", {
        name: "フォルダ「[UNIT_TEST_418]変更」を削除",
      }),
    );
    await user.keyboard("{Enter}");
    dialog = await screen.findByRole("dialog", {
      name: "フォルダ「[UNIT_TEST_418]変更」を削除",
    });
    await tabTo(user, within(dialog).getByRole("button", { name: "削除する" }));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(folderRegions()).toHaveLength(0));
    expect(writes.map((request) => request.method)).toEqual([
      "POST",
      "PATCH",
      "PUT",
      "DELETE",
      "DELETE",
    ]);
  });
});

describe("#418 2-7 AC-1・AC-4: FE-07 フォルダに入れる候補", () => {
  it("#418 2-7 AC-1・AC-4: FE-07 お知らせ専用・案件専用を候補に出さず、別フォルダ所属の通常チャンネルは移せる", async () => {
    const normal = folderChannel(1);
    const announcement = folderChannel(2, { purpose: "announcement" });
    const caseChannel = folderChannel(3, { purpose: "case" });
    respondFolderLists(() =>
      folderPage(
        [channelFolder(1, { channels: [normal] }), channelFolder(2)],
        [announcement, caseChannel],
      ),
    );
    const { user } = renderManager();
    const dialog = await openPut(user);
    const channel = within(dialog).getByRole("combobox", {
      name: "チャンネル",
    });
    const channelSelect = channel;
    if (!(channelSelect instanceof HTMLSelectElement))
      throw new Error("チャンネルの欄が select ではありません");
    expect(
      within(channel).getByRole("option", { name: normal.name }),
    ).toBeTruthy();
    expect(
      within(channel).queryByRole("option", { name: announcement.name }),
    ).toBeNull();
    expect(
      within(channel).queryByRole("option", { name: caseChannel.name }),
    ).toBeNull();
  });

  it("#418 2-7 AC-4: FE-07 投入409の「お知らせのチャンネルはフォルダに入れられません」を表示して所属を変えない", async () => {
    const channel = folderChannel(1);
    respondFolderLists(() => folderPage([channelFolder(1)], [channel]));
    respondFolderWrites(() =>
      folderFailure(409, "お知らせのチャンネルはフォルダに入れられません"),
    );
    const { user } = renderManager();
    const dialog = await openPut(user);
    await user.selectOptions(
      within(dialog).getByLabelText("チャンネル"),
      channel.id,
    );
    await user.selectOptions(
      within(dialog).getByLabelText("フォルダ"),
      folderId(1),
    );
    await user.click(within(dialog).getByRole("button", { name: "入れる" }));
    expect(
      await within(dialog).findByText(
        "お知らせのチャンネルはフォルダに入れられません",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "フォルダなし" })).getByText(
        channel.name,
      ),
    ).toBeTruthy();
    expect(
      within(await findFolder(folderName(1))).queryByText(channel.name),
    ).toBeNull();
  });
});

describe("#418 2-7 AC-2: FE-08 ページ送り", () => {
  it("#418 2-7 AC-2: FE-08 21件目をさらに表示で取得し、先頭20件を残し、カーソルとmanageを送る", async () => {
    const first = Array.from({ length: 20 }, (_, index) =>
      channelFolder(index + 1),
    );
    const calls = respondFolderLists((url) =>
      url.searchParams.has("cursor")
        ? folderPage([channelFolder(21)])
        : folderPage(first, [], { nextCursor: "test-418-folder-cursor" }),
    );
    const { user } = renderManager();
    await findFolder(folderName(20));
    expect(
      screen.queryByRole("region", { name: `フォルダ「${folderName(21)}」` }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "さらに表示" }));
    await findFolder(folderName(21));
    expect(folderRegions()).toHaveLength(21);
    expect(await findFolder(folderName(1))).toBeTruthy();
    expect(calls.map((url) => url.searchParams.get("cursor"))).toEqual([
      null,
      "test-418-folder-cursor",
    ]);
    expect(
      calls.every((url) => url.searchParams.get("view") === "manage"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "さらに表示" })).toBeNull();
  });
});

describe("#418 2-7 AC-1・AC-2・AC-4: S-32 狭い幅の折りたたみと行メニュー", () => {
  it("#418 2-7 AC-2: S-32 狭い幅ではフォルダを見出しにし、文字で開閉を示し、EnterとSpaceで個別に開閉できる", async () => {
    stubs.setDesktop(false);
    const firstChannel = folderChannel(1);
    const secondChannel = folderChannel(2);
    respondFolderLists(() =>
      folderPage([
        channelFolder(1, { channels: [firstChannel] }),
        channelFolder(2, { channels: [secondChannel] }),
      ]),
    );
    const { user } = renderManager();
    const first = await findFolder(folderName(1));
    const second = await findFolder(folderName(2));
    const { heading, toggle } = await expandFolder(user, first);
    const other = await expandFolder(user, second);
    expect(heading.textContent).toContain(folderName(1));
    expect(
      within(heading).getByRole("button", {
        name: (name) => name.includes(folderName(1)),
      }),
    ).toBe(toggle);
    expect(heading.textContent).toContain("開いています");
    const controls = toggle.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls ?? "")).not.toBeNull();
    await tabTo(user, toggle);
    await user.keyboard("{Enter}");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(heading.textContent).toContain("閉じています");
    expect(
      within(first).queryByRole("button", {
        name: `チャンネル「${firstChannel.name}」の操作`,
      }),
    ).toBeNull();
    expect(other.toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(second).getByRole("button", {
        name: `チャンネル「${secondChannel.name}」の操作`,
      }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(toggle);
    await user.keyboard(" ");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(heading.textContent).toContain("開いています");
    expect(
      within(first).getByRole("button", {
        name: `チャンネル「${firstChannel.name}」の操作`,
      }),
    ).toBeTruthy();
    expect(other.toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it.each(["フォルダ", "チャンネル"])(
    "#418 2-7 AC-1・AC-4: S-32 狭い幅の%s行は対象名つきの…メニューに操作をまとめ、Escで閉じてボタンにフォーカスを戻す",
    async (target) => {
      stubs.setDesktop(false);
      const channel = folderChannel(1);
      respondFolderLists(() =>
        folderPage([
          channelFolder(1, { channels: [channel] }),
          channelFolder(2),
        ]),
      );
      const { user } = renderManager();
      const first = await findFolder(folderName(1));
      await expandFolder(user, first);
      for (const name of [
        `フォルダ「${folderName(1)}」の名前を変更`,
        `フォルダ「${folderName(1)}」を削除`,
        `フォルダ「${folderName(1)}」を上へ`,
        `フォルダ「${folderName(1)}」を下へ`,
        `チャンネル「${channel.name}」をフォルダ「${folderName(1)}」から外す`,
      ])
        expect(within(first).queryByRole("button", { name })).toBeNull();
      const name =
        target === "フォルダ"
          ? `フォルダ「${folderName(1)}」の操作`
          : `チャンネル「${channel.name}」の操作`;
      const { button, menu } = await openRowMenu(user, name);
      expect(
        within(menu)
          .getAllByRole("menuitem")
          .map((item) => item.textContent?.trim())
          .sort(),
      ).toEqual(
        (target === "フォルダ"
          ? ["名前を変更", "削除", "上へ", "下へ"]
          : ["フォルダから外す"]
        ).sort(),
      );
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(button);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it.each(["名前を変更", "削除", "上へ", "下へ"])(
    "#418 2-7 AC-1・AC-2: S-32 狭い幅のフォルダ行のメニューからキーボードで%sを選べる",
    async (action) => {
      stubs.setDesktop(false);
      let current = folderPage([
        channelFolder(1),
        channelFolder(2),
        channelFolder(3),
      ]);
      respondFolderLists(() => current);
      const order = action === "上へ" ? [2, 1, 3] : [1, 3, 2];
      const writes = respondFolderWrites(() => {
        current = folderPage(
          order.map((n, index) =>
            channelFolder(n, { sortOrder: index + 1, version: 4 }),
          ),
        );
        return HttpResponse.json({
          items: current.items.map(({ id, sortOrder, version }) => ({
            id,
            sortOrder,
            version,
          })),
        });
      });
      const { user } = renderManager();
      await findFolder(folderName(2));
      const { menu } = await openRowMenu(
        user,
        `フォルダ「${folderName(2)}」の操作`,
      );
      await selectMenuItem(user, menu, action);
      expect(screen.queryByRole("menu")).toBeNull();
      if (action === "名前を変更" || action === "削除") {
        expect(
          await screen.findByRole("dialog", {
            name:
              action === "名前を変更"
                ? `フォルダ「${folderName(2)}」の名前を変更`
                : `フォルダ「${folderName(2)}」を削除`,
          }),
        ).toBeTruthy();
        expect(writes).toHaveLength(0);
      } else {
        await waitFor(() =>
          expect(writes).toEqual([
            {
              method: "POST",
              path: `/api/channel-folders/${folderId(2)}/move`,
              body: {
                direction: action === "上へ" ? "up" : "down",
                version: 3,
              },
            },
          ]),
        );
        await waitFor(() =>
          expect(
            folderRegions().map(
              (region) => within(region).getByRole("heading").textContent,
            ),
          ).toEqual(order.map((n) => expect.stringContaining(folderName(n)))),
        );
        await expectSaved();
      }
    },
  );

  it("#418 2-7 AC-4・AC-5: S-32 狭い幅のチャンネル行のメニューからキーボードで外し、フォルダなしへ反映する", async () => {
    stubs.setDesktop(false);
    const channel = folderChannel(1);
    let current = folderPage([channelFolder(1, { channels: [channel] })]);
    respondFolderLists(() => current);
    const writes = respondFolderWrites(() => {
      current = folderPage([channelFolder(1)], [channel]);
      return noContent();
    });
    const { user } = renderManager();
    await expandFolder(user, await findFolder(folderName(1)));
    const { menu } = await openRowMenu(
      user,
      `チャンネル「${channel.name}」の操作`,
    );
    await selectMenuItem(user, menu, "フォルダから外す");
    expect(
      await within(
        screen.getByRole("region", { name: "フォルダなし" }),
      ).findByText(channel.name),
    ).toBeTruthy();
    expect(
      within(await findFolder(folderName(1))).queryByText(channel.name),
    ).toBeNull();
    expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
      {
        method: "DELETE",
        path: `/api/channel-folders/${folderId(1)}/channels/${channel.id}`,
      },
    ]);
    await expectSaved();
  });

  it("#418 2-7 AC-1・AC-2・AC-4: S-32 広い幅では従来の名前変更・削除・上へ・下へ・外すボタンを並べる", async () => {
    const channel = folderChannel(1);
    respondFolderLists(() =>
      folderPage([channelFolder(1, { channels: [channel] }), channelFolder(2)]),
    );
    renderManager();
    const first = await findFolder(folderName(1));
    const heading = within(first).getByRole("heading", { name: folderName(1) });
    expect(within(heading).queryByRole("button")).toBeNull();
    expect(within(first).queryByRole("button", { name: /の操作$/ })).toBeNull();
    expect(
      within(first)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      `チャンネル「${channel.name}」をフォルダ「${folderName(1)}」から外す`,
      `フォルダ「${folderName(1)}」の名前を変更`,
      `フォルダ「${folderName(1)}」を削除`,
      `フォルダ「${folderName(1)}」を上へ`,
      `フォルダ「${folderName(1)}」を下へ`,
    ]);
  });
});

describe("#418 2-7 AC-1: FE-09 管理対象とキャッシュ", () => {
  it("#418 2-7 AC-1: FE-09 一覧キャッシュを利用者ID・管理対象・manageで分け、対象切替で前の一覧を出さない", async () => {
    respondFolderSession(
      [FOLDER_PERMISSION, "perm.workspace.create"],
      FOLDER_ADMIN,
    );
    respondFolderDepartments();
    const gate = deferredFolderResponse();
    const calls = respondFolderLists(async (url) => {
      if (url.pathname === "/api/company/channel-folders")
        return folderPage([channelFolder(1)]);
      await gate.promise;
      return folderPage([channelFolder(2)]);
    });
    const { user, client } = renderManager();
    await findFolder(folderName(1));
    try {
      await user.selectOptions(
        screen.getByLabelText("管理対象"),
        FOLDER_DEPARTMENT.id,
      );
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(
        screen.queryByRole("region", { name: `フォルダ「${folderName(1)}」` }),
      ).toBeNull();
      const keys = client
        .getQueryCache()
        .findAll({ queryKey: ["channel-folders"] })
        .map((query) => query.queryKey);
      expect(keys).toHaveLength(2);
      expect(
        keys.every(
          (key) => key.includes(FOLDER_ADMIN.id) && key.includes("manage"),
        ),
      ).toBe(true);
      expect(JSON.stringify(keys)).toContain("company");
      expect(JSON.stringify(keys)).toContain(FOLDER_DEPARTMENT.id);
    } finally {
      gate.release();
    }
    await findFolder(folderName(2));
  });
});
