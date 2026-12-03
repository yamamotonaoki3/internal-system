import { act, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { FolderedChannelList } from "./components/FolderedChannelList";
import {
  FOLDER_DEPARTMENT,
  channelFolder,
  deferredFolderResponse,
  folderChannel,
  folderFailure,
  folderPage,
  respondFolderLists,
  respondFolderSession,
} from "../../test/channel-folder-handlers";
import {
  DISPLAY_ANNOUNCEMENT,
  DISPLAY_JOINED,
  DISPLAY_PRIVATE,
  DISPLAY_PUBLIC,
  DISPLAY_SECRET,
  DISPLAY_UNFILED,
  displayLinkClassName,
  displayPage,
  linkNames,
  renderFolderDisplay,
  sectionOf,
} from "../../test/channel-folder-display-harness";

import { server } from "../../test/server";

beforeEach(() => respondFolderSession());
function list(variant: "sidebar" | "browse" = "sidebar") {
  return variant === "sidebar" ? (
    <FolderedChannelList
      scope={FOLDER_DEPARTMENT.id}
      variant="sidebar"
      linkClassName={displayLinkClassName}
    />
  ) : (
    <FolderedChannelList scope={FOLDER_DEPARTMENT.id} variant="browse" />
  );
}

describe("#419 2-7 社員のフォルダ別の並び", () => {
  it("#419 2-7 AC-2: FE-01 お知らせを先頭に固定し、フォルダ順・応答の行順・最後のフォルダなしを保ち重ねない（AC-5・C-111）", async () => {
    respondFolderLists({
      normal: () =>
        folderPage(
          [
            channelFolder(4191, {
              name: "[UNIT_TEST]Z_先のフォルダ",
              sortOrder: 10,
              channels: [DISPLAY_JOINED, DISPLAY_PUBLIC, DISPLAY_PRIVATE],
            }),
            channelFolder(4192, {
              name: "[UNIT_TEST]A_後のフォルダ",
              sortOrder: 20,
            }),
          ],
          [DISPLAY_UNFILED, DISPLAY_ANNOUNCEMENT],
        ),
      manage: () => folderPage(),
    });
    const { container } = renderFolderDisplay(list());
    await screen.findByRole("link", { name: DISPLAY_UNFILED.name });
    expect(linkNames(container)).toEqual([
      DISPLAY_ANNOUNCEMENT.name,
      DISPLAY_JOINED.name,
      DISPLAY_PUBLIC.name,
      DISPLAY_PRIVATE.name,
      DISPLAY_UNFILED.name,
    ]);
    const text = container.textContent ?? "";
    expect(text.indexOf("[UNIT_TEST]Z_先のフォルダ")).toBeLessThan(
      text.indexOf("[UNIT_TEST]A_後のフォルダ"),
    );
    expect(text.indexOf("[UNIT_TEST]A_後のフォルダ")).toBeLessThan(
      text.indexOf("フォルダなし"),
    );
    expect(
      screen.getAllByRole("link", { name: DISPLAY_ANNOUNCEMENT.name }),
    ).toHaveLength(1);
    expect(screen.queryByRole("region", { name: /フォルダ/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /先のフォルダ|後のフォルダ/ }),
    ).toBeNull();
  });

  it("#419 2-7 AC-6: FE-02 空のフォルダも常に開き、チャンネルがありませんと表示する", async () => {
    respondFolderLists({
      normal: () => folderPage([channelFolder(1, { name: "[UNIT_TEST]空" })]),
      manage: () => folderPage(),
    });
    renderFolderDisplay(list());
    expect(await screen.findByText("[UNIT_TEST]空")).toBeTruthy();
    expect(
      within(sectionOf("[UNIT_TEST]空")).getByText("チャンネルがありません"),
    ).toBeTruthy();
  });

  it.each(["sidebar", "browse"] as const)(
    "#419 2-7 AC-2: FE-03 %sの読み込み中は空の案内を出さず、応答が来たら並びを表示する",
    async (variant) => {
      const gate = deferredFolderResponse();
      respondFolderLists({
        normal: async () => {
          await gate.promise;
          return displayPage();
        },
        manage: () => folderPage(),
      });
      renderFolderDisplay(
        variant === "sidebar" ? (
          list()
        ) : (
          <FolderedChannelList scope={FOLDER_DEPARTMENT.id} variant="browse" />
        ),
      );
      const loadingText =
        variant === "sidebar"
          ? "自部署のチャンネルを読み込み中です"
          : "読み込み中です";
      try {
        expect(
          await screen.findByText(loadingText, { exact: true }),
        ).toBeTruthy();
        expect(screen.queryByText("チャンネルはありません")).toBeNull();
      } finally {
        gate.release();
      }
      await screen.findByRole("link", { name: DISPLAY_JOINED.name });
      expect(screen.queryByText(loadingText, { exact: true })).toBeNull();
    },
  );

  it("#419 2-7 AC-2: FE-03 取得失敗は欄のalertで知らせ、空の成功に見せない", async () => {
    respondFolderLists({
      normal: () => folderFailure(503, "[UNIT_TEST]一覧を取得できません"),
      manage: () => folderPage(),
    });
    renderFolderDisplay(list());
    expect((await screen.findByRole("alert")).textContent).toContain(
      "[UNIT_TEST]一覧を取得できません",
    );
    expect(screen.queryByText("チャンネルはありません")).toBeNull();
    expect(screen.queryByText("チャンネルがありません")).toBeNull();
  });

  it("#419 2-7 AC-2: FE-03 フォルダもチャンネルも無いときはチャンネルはありませんと表示する", async () => {
    respondFolderLists({
      normal: () => folderPage(),
      manage: () => folderPage(),
    });
    renderFolderDisplay(list());
    expect(await screen.findByText("チャンネルはありません")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("#419 2-7 AC-2: FE-04 21件目を読み込んでも最初のページのお知らせとフォルダなしが消えない（AC-5）", async () => {
    const reads = respondFolderLists({
      normal: (url) =>
        url.searchParams.has("cursor")
          ? folderPage([
              channelFolder(21, {
                name: "[UNIT_TEST]21番目",
                channels: [folderChannel(21)],
              }),
            ])
          : folderPage(
              Array.from({ length: 20 }, (_, index) =>
                channelFolder(index + 1),
              ),
              [DISPLAY_UNFILED, DISPLAY_ANNOUNCEMENT],
              { nextCursor: "test_cursor_21" },
            ),
      manage: () => folderPage(),
    });
    const { user } = renderFolderDisplay(list());
    await screen.findByRole("link", { name: DISPLAY_UNFILED.name });
    await user.click(
      screen.getByRole("button", { name: "自部署のチャンネルをさらに表示" }),
    );
    await screen.findByText("[UNIT_TEST]21番目");
    expect(
      screen.getAllByRole("link", { name: DISPLAY_ANNOUNCEMENT.name }),
    ).toHaveLength(1);
    expect(
      screen.getByRole("link", { name: DISPLAY_UNFILED.name }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "自部署のチャンネルをさらに表示" }),
    ).toBeNull();
    expect(reads.map((url) => url.searchParams.get("cursor"))).toEqual([
      null,
      "test_cursor_21",
    ]);
  });

  it.each(["sidebar", "browse"] as const)(
    "#419 2-7 AC-3: FE-05 %sは通常のGETだけを使い、管理用だけの非公開の名前とIDを出さない",
    async (variant) => {
      const reads = respondFolderLists({
        normal: () => displayPage(),
        manage: () => folderPage([], [DISPLAY_SECRET]),
      });
      const { container } = renderFolderDisplay(
        variant === "sidebar" ? (
          list()
        ) : (
          <FolderedChannelList scope={FOLDER_DEPARTMENT.id} variant="browse" />
        ),
      );
      await screen.findByRole("link", { name: DISPLAY_JOINED.name });
      await waitFor(() => expect(reads.length).toBeGreaterThan(0));
      expect(
        reads.every((url) =>
          [null, "normal"].includes(url.searchParams.get("view")),
        ),
      ).toBe(true);
      expect(container.textContent).not.toContain(DISPLAY_SECRET.name);
      expect(container.innerHTML).not.toContain(DISPLAY_SECRET.id);
      expect(
        within(container).queryByRole("link", { name: DISPLAY_SECRET.name }),
      ).toBeNull();
    },
  );
});

const listErrorMessage = "[UNIT_TEST]一覧を取り直せません";
const departmentMore = "自部署のチャンネルをさらに表示";

it.each(["sidebar", "browse"] as const)(
  "#430 AC-1: T-01 %s は一覧の取り直しに失敗しても読み込み済みの行を残し、回復時に更新する",
  async (variant) => {
    const updated = { ...DISPLAY_UNFILED, name: "[UNIT_TEST]更新後の専用" };
    respondFolderLists({
      normal: (_url, call) => {
        if (call === 2) return folderFailure(503, listErrorMessage);
        if (call === 1) return displayPage();
        return folderPage(displayPage().items, [updated, DISPLAY_ANNOUNCEMENT]);
      },
      manage: () => folderPage(),
    });
    const { client } = renderFolderDisplay(list(variant));
    await screen.findByRole("link", { name: DISPLAY_UNFILED.name });

    const refetch = () =>
      act(async () => {
        await client.refetchQueries({ queryKey: ["channel-folders"] });
      });
    await refetch();
    expect((await screen.findByRole("alert")).textContent).toBe(
      listErrorMessage,
    );
    for (const channel of [
      DISPLAY_ANNOUNCEMENT,
      DISPLAY_JOINED,
      DISPLAY_PUBLIC,
      DISPLAY_PRIVATE,
      DISPLAY_UNFILED,
    ]) {
      expect(screen.getByRole("link", { name: channel.name })).toBeTruthy();
    }
    expect(screen.queryByText("チャンネルはありません")).toBeNull();

    await refetch();
    await screen.findByRole("link", { name: updated.name });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("link", { name: DISPLAY_UNFILED.name }),
    ).toBeNull();
  },
);

it("#430 AC-1: T-02 続きの取得に失敗しても1ページ目を残し、同じ続きから再試行できる", async () => {
  const folders = Array.from({ length: 20 }, (_, index) =>
    channelFolder(index + 1, { channels: [folderChannel(index + 1)] }),
  );
  const last = folderChannel(21);
  const reads = respondFolderLists({
    normal: (url, call) => {
      if (!url.searchParams.has("cursor")) {
        return folderPage(folders, [DISPLAY_ANNOUNCEMENT, DISPLAY_UNFILED], {
          nextCursor: "test_cursor_21",
        });
      }
      return call === 2
        ? folderFailure(503, listErrorMessage)
        : folderPage([channelFolder(21, { channels: [last] })]);
    },
    manage: () => folderPage(),
  });
  const { user } = renderFolderDisplay(list());
  await user.click(await screen.findByRole("button", { name: departmentMore }));
  expect((await screen.findByRole("alert")).textContent).toBe(listErrorMessage);
  for (const channel of [
    ...folders.flatMap((folder) => folder.channels),
    DISPLAY_ANNOUNCEMENT,
    DISPLAY_UNFILED,
  ]) {
    expect(screen.getByRole("link", { name: channel.name })).toBeTruthy();
  }
  const more = screen.getByRole("button", { name: departmentMore });
  expect(more).toHaveProperty("disabled", false);
  await user.click(more);
  await screen.findByRole("link", { name: last.name });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: departmentMore })).toBeNull();
  expect(reads.map((url) => url.searchParams.get("cursor"))).toEqual([
    null,
    "test_cursor_21",
    "test_cursor_21",
  ]);
});

it("#430 AC-1: T-03 空の一覧の取り直しに失敗した間は、空の案内をエラーに置き換える", async () => {
  respondFolderLists({
    normal: (_url, call) =>
      call === 2 ? folderFailure(503, listErrorMessage) : folderPage(),
    manage: () => folderPage(),
  });
  const { client } = renderFolderDisplay(list());
  await screen.findByText("チャンネルはありません");

  await act(async () => {
    await client.refetchQueries({ queryKey: ["channel-folders"] });
  });
  expect((await screen.findByRole("alert")).textContent).toBe(listErrorMessage);
  expect(screen.queryByText("チャンネルはありません")).toBeNull();
  expect(screen.queryByText("フォルダなし")).toBeNull();

  await act(async () => {
    await client.refetchQueries({ queryKey: ["channel-folders"] });
  });
  await screen.findByText("チャンネルはありません");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("#430 AC-1: T-04 セッションの取り直しに失敗しても本人の一覧を残す", async () => {
  respondFolderLists({
    normal: () => displayPage(),
    manage: () => folderPage(),
  });
  const { client } = renderFolderDisplay(list());
  await screen.findByRole("link", { name: DISPLAY_JOINED.name });
  const message = "[UNIT_TEST]セッションを取り直せません";
  server.use(http.get("/api/auth/session", () => folderFailure(503, message)));

  const refetch = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: ["auth", "session"] });
    });
  await refetch();
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("link", { name: DISPLAY_JOINED.name })).toBeTruthy();

  respondFolderSession();
  await refetch();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByRole("link", { name: DISPLAY_JOINED.name })).toBeTruthy();
});

it.each(["sidebar", "browse"] as const)(
  "#430 AC-2: T-14 %s はフォルダにだけ行があるとき、フォルダなしの見出しの下に空の案内を出す",
  async (variant) => {
    respondFolderLists({
      normal: () =>
        folderPage([channelFolder(1, { channels: [DISPLAY_JOINED] })]),
      manage: () => folderPage(),
    });
    renderFolderDisplay(list(variant));
    const heading = await screen.findByText("フォルダなし");
    const empty = screen.getByText("チャンネルがありません");
    expect(heading.nextElementSibling).toBe(empty);
    expect(
      screen.getByRole("link", { name: DISPLAY_JOINED.name }),
    ).toBeTruthy();
  },
);

it("#430 AC-2: T-15 お知らせだけのときは先頭に1件表示し、フォルダなしには空の案内を出す", async () => {
  respondFolderLists({
    normal: () => folderPage([], [DISPLAY_ANNOUNCEMENT]),
    manage: () => folderPage(),
  });
  renderFolderDisplay(list());
  const heading = await screen.findByText("フォルダなし");
  const announcement = screen.getByRole("link", {
    name: DISPLAY_ANNOUNCEMENT.name,
  });
  expect(announcement.compareDocumentPosition(heading)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(heading.nextElementSibling).toBe(
    screen.getByText("チャンネルがありません"),
  );
});

it("#430 AC-2: T-16 フォルダもチャンネルも無ければ一覧全体の空の案内だけを出す", async () => {
  respondFolderLists();
  renderFolderDisplay(list());
  await screen.findByText("チャンネルはありません");
  expect(screen.queryByText("フォルダなし")).toBeNull();
  expect(screen.queryByText("チャンネルがありません")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
});

it.each([
  ["browse", "さらに表示"],
  ["sidebar", "自部署のチャンネルをさらに表示"],
] as const)(
  "#430 AC-3: T-18 %s の続きのボタン名は「%s」",
  async (variant, name) => {
    respondFolderLists({
      normal: () =>
        folderPage([channelFolder(1, { channels: [DISPLAY_JOINED] })], [], {
          nextCursor: "test_cursor",
        }),
      manage: () => folderPage(),
    });
    renderFolderDisplay(list(variant));
    const button = await screen.findByRole("button", { name, exact: true });
    expect(screen.getAllByRole("button")).toEqual([button]);
  },
);
