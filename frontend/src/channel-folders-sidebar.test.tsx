import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useRef, useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Drawer } from "./features/app-shell/Drawer";
import { SidebarNav } from "./features/app-shell/SidebarNav";
import { ChannelFolderManager } from "./features/channel-folders";
import { JoinedChannelsSection } from "./features/channels";
import { ChannelsPage } from "./pages/ChannelsPage";
import { installDomStubs, type DomStubs } from "./test/app-shell-harness";
import {
  FOLDER_DEPARTMENT,
  channelFolder,
  folderPage,
  respondFolderLists,
  respondFolderProfile,
  respondFolderSession,
} from "./test/channel-folder-handlers";
import {
  DISPLAY_JOINED,
  DISPLAY_SECRET,
  chooseScope,
  displayClient,
  displayLinkClassName,
  displayPage,
  renderFolderDisplay,
  sectionOf,
} from "./test/channel-folder-display-harness";
import { channelItem, respondChannels } from "./test/channel-handlers";
import { server } from "./test/server";
import { createRenderWatch } from "./test/render-watch";

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
  respondFolderSession();
  respondFolderProfile();
});
afterEach(() => stubs.restore());
const own = channelItem("4191", {
  ...DISPLAY_JOINED,
  roomId: DISPLAY_JOINED.id,
  departmentId: FOLDER_DEPARTMENT.id,
  departmentName: FOLDER_DEPARTMENT.name,
});
const other = channelItem("4192", {
  name: "[UNIT_TEST]他部署の参加中",
  joined: true,
  departmentId: "test_department_other",
});
const company = channelItem("4193", {
  name: "[UNIT_TEST]会社の参加中",
  joined: true,
});

it.each([
  {
    exclude: true,
    description: "自部署の除外を指定すると参加中の欄から自部署を除く",
  },
  {
    exclude: false,
    description: "自部署の除外を指定しないと参加中の欄に既存の全件を保つ",
  },
])("#419 2-7 AC-2: FE-09 $description", async ({ exclude }) => {
  respondChannels([own, other, company]);
  renderFolderDisplay(
    <JoinedChannelsSection
      linkClassName={displayLinkClassName}
      {...(exclude ? { excludeDepartmentId: FOLDER_DEPARTMENT.id } : {})}
    />,
  );
  await screen.findByRole("link", { name: other.name });
  expect(screen.queryAllByRole("link", { name: own.name })).toHaveLength(
    exclude ? 0 : 1,
  );
  expect(screen.getByRole("link", { name: company.name })).toBeTruthy();
});

it.each([true, false])(
  "#419 2-7 AC-2: FE-09b 1ページ目をすべて除いても続きを残し、最終ページの他部署あり=%sで空の案内を判定する",
  async (hasOther) => {
    const cursors: (string | null)[] = [];
    server.use(
      http.get("/api/channels", ({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        cursors.push(cursor);
        return HttpResponse.json(
          cursor === null
            ? {
                items: Array.from({ length: 20 }, (_, n) => ({
                  ...own,
                  id: `test_channel_own_${n}`,
                  roomId: `test_channel_own_${n}`,
                })),
                nextCursor: "test_next",
              }
            : {
                items: [
                  {
                    ...own,
                    id: "test_channel_own_last",
                    roomId: "test_channel_own_last",
                  },
                  ...(hasOther ? [other] : []),
                ],
                nextCursor: null,
              },
        );
      }),
    );
    const { user } = renderFolderDisplay(
      <JoinedChannelsSection
        linkClassName={displayLinkClassName}
        excludeDepartmentId={FOLDER_DEPARTMENT.id}
      />,
    );
    const more = await screen.findByRole("button", { name: "さらに表示" });
    expect(screen.queryByText("参加中のチャンネルはありません")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    await user.click(more);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "さらに表示" })).toBeNull(),
    );
    expect(screen.queryAllByRole("link", { name: own.name })).toHaveLength(0);
    if (hasOther) {
      expect(screen.getByRole("link", { name: other.name })).toBeTruthy();
      expect(screen.queryByText("参加中のチャンネルはありません")).toBeNull();
    } else
      expect(screen.getByText("参加中のチャンネルはありません")).toBeTruthy();
    expect(cursors).toEqual([null, "test_next"]);
  },
);

it("#419 2-7 AC-2: FE-10 自部署の参加中は自部署の欄だけ、会社と他部署は参加中の欄だけに1件ずつ出す", async () => {
  respondChannels([own, other, company]);
  respondFolderLists({
    normal: () => displayPage(),
    manage: () => folderPage(),
  });
  renderFolderDisplay(<SidebarNav />);
  await screen.findByText(`自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`);
  await screen.findByRole("link", { name: other.name });
  await screen.findByRole("link", { name: own.name });
  expect(screen.getAllByRole("link", { name: own.name })).toHaveLength(1);
  const joined = sectionOf("参加中のチャンネル");
  expect(within(joined).queryByRole("link", { name: own.name })).toBeNull();
  expect(within(joined).getByRole("link", { name: other.name })).toBeTruthy();
  expect(within(joined).getByRole("link", { name: company.name })).toBeTruthy();
  const ownSection = sectionOf(
    `自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`,
  );
  expect(within(ownSection).getByRole("link", { name: own.name })).toBeTruthy();
  expect(
    within(ownSection).queryByRole("link", { name: other.name }),
  ).toBeNull();
  expect(screen.getAllByRole("link", { name: other.name })).toHaveLength(1);
  expect(screen.getAllByRole("link", { name: company.name })).toHaveLength(1);
});

it("#419 2-7 AC-3: FE-11 同じキャッシュでS-32の非公開を読んだ後も社員のサイドバーとS-09に名前もIDも混ざらない", async () => {
  const reads = respondFolderLists({
    normal: () => displayPage(),
    manage: () =>
      folderPage([
        channelFolder(4191, {
          name: "[UNIT_TEST]共通連絡",
          channels: [DISPLAY_SECRET],
        }),
      ]),
  });
  const client = displayClient();
  const manager = renderFolderDisplay(
    <ChannelFolderManager />,
    client,
    `/channel-folders?scope=${FOLDER_DEPARTMENT.id}`,
  );
  await screen.findByText(DISPLAY_SECRET.name);
  manager.unmount();
  respondChannels([own]);
  const watch = createRenderWatch([DISPLAY_SECRET.name]);
  watch.arm();
  const { user, container } = renderFolderDisplay(
    <watch.Watch>
      <SidebarNav />
      <main>
        <ChannelsPage />
      </main>
    </watch.Watch>,
    client,
  );
  await screen.findByText(`自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`);
  await screen.findByRole("option", { name: FOLDER_DEPARTMENT.name });
  const manageBefore = reads.filter(
    (url) => url.searchParams.get("view") === "manage",
  ).length;
  await chooseScope(user, FOLDER_DEPARTMENT.id);
  await within(screen.getByRole("main")).findByText("[UNIT_TEST]共通連絡");
  expect(container.textContent).not.toContain(DISPLAY_SECRET.name);
  expect(container.innerHTML).not.toContain(DISPLAY_SECRET.id);
  expect(watch.commits()).toBeGreaterThan(0);
  expect(watch.hits).toEqual([]);
  expect(
    reads.filter((url) => url.searchParams.get("view") === "manage"),
  ).toHaveLength(manageBefore);
  expect(reads.some((url) => url.searchParams.get("view") !== "manage")).toBe(
    true,
  );
});

function DrawerHarness() {
  const [open, setOpen] = useState(false);
  const openerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={openerRef} onClick={() => setOpen(true)}>
        メニューを開く
      </button>
      <Drawer
        id="test_drawer_419"
        open={open}
        onOpenChange={setOpen}
        openerRef={openerRef}
      />
    </>
  );
}

it.each([
  { target: "channel", action: "クリック" },
  { target: "channel", action: "Enter" },
  { target: "manage", action: "クリック" },
  { target: "manage", action: "Enter" },
])(
  "#419 2-7 AC-2: FE-16 狭い幅で$targetを$actionで選ぶとドロワーを閉じて移る（AC-1）",
  async ({ target, action }) => {
    stubs.setDesktop(false);
    respondFolderLists({
      normal: () => displayPage(true),
      manage: () => folderPage(),
    });
    const { user } = renderFolderDisplay(<DrawerHarness />);
    await user.click(screen.getByRole("button", { name: "メニューを開く" }));
    const drawer = screen.getByRole("dialog", { name: "メニュー" });
    const name = target === "channel" ? DISPLAY_JOINED.name : "フォルダを管理";
    const link = await within(drawer).findByRole("link", { name });
    if (action === "Enter") {
      link.focus();
      await user.keyboard("{Enter}");
    } else await user.click(link);
    await waitFor(() => expect(drawer.hasAttribute("open")).toBe(false));
    expect(screen.getByTestId("display-location").textContent).toBe(
      target === "channel"
        ? `/channels/${DISPLAY_JOINED.id}`
        : `/channel-folders?scope=${FOLDER_DEPARTMENT.id}`,
    );
  },
);

it.each(["channel", "manage"])(
  "#419 2-7 AC-2: FE-17 パソコンの通知なしのサイドバーで%sを押してもエラーなく移る（AC-1）",
  async (target) => {
    stubs.setDesktop(true);
    respondFolderLists({
      normal: () => displayPage(true),
      manage: () => folderPage(),
    });
    const { user } = renderFolderDisplay(<SidebarNav />);
    await user.click(
      await screen.findByRole("link", {
        name: target === "channel" ? DISPLAY_JOINED.name : "フォルダを管理",
      }),
    );
    expect(screen.getByTestId("display-location").textContent).toBe(
      target === "channel"
        ? `/channels/${DISPLAY_JOINED.id}`
        : `/channel-folders?scope=${FOLDER_DEPARTMENT.id}`,
    );
  },
);
