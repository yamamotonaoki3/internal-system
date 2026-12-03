import { screen, waitFor, within } from "@testing-library/react";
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
} from "../../test/channel-folder-display-harness";

beforeEach(() => respondFolderSession());
const list = () => (
  <FolderedChannelList
    scope={FOLDER_DEPARTMENT.id}
    variant="sidebar"
    linkClassName={displayLinkClassName}
  />
);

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
    expect(screen.getByText("チャンネルがありません")).toBeTruthy();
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
    await user.click(screen.getByRole("button", { name: "さらに表示" }));
    await screen.findByText("[UNIT_TEST]21番目");
    expect(
      screen.getAllByRole("link", { name: DISPLAY_ANNOUNCEMENT.name }),
    ).toHaveLength(1);
    expect(
      screen.getByRole("link", { name: DISPLAY_UNFILED.name }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "さらに表示" })).toBeNull();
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
