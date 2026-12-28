import {
  focusManager,
  onlineManager,
  useIsFetching,
} from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useRef, useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Drawer } from "./features/app-shell/Drawer";
import { SidebarNav } from "./features/app-shell/SidebarNav";
import {
  ChannelFolderAccessGuard,
  ChannelFolderManager,
} from "./features/channel-folders";
import { JoinedChannelsSection } from "./features/channels";
import { ChannelsPage } from "./pages/ChannelsPage";
import { installDomStubs, type DomStubs } from "./test/app-shell-harness";
import {
  FOLDER_DEPARTMENT,
  OTHER_FOLDER_DEPARTMENT,
  channelFolder,
  folderChannel,
  folderFailure,
  folderPage,
  folderSession,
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
  holdDisplayResponse,
  renderFolderDisplay,
  sectionOf,
  watchSidebarLinks,
} from "./test/channel-folder-display-harness";
import {
  channelItem,
  ignoringSection,
  respondChannels,
} from "./test/channel-handlers";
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
    <ChannelFolderAccessGuard fallback={null}>
      <ChannelFolderManager />
    </ChannelFolderAccessGuard>,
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

const departmentLabel = (name = FOLDER_DEPARTMENT.name) =>
  `自部署のチャンネル（${name}）`;
const ownSection = () => within(sectionOf(departmentLabel()));
const joinedSection = () => within(sectionOf("参加中のチャンネル"));
const departmentLoading = "自部署のチャンネルを読み込み中です";
const folderError = "[UNIT_TEST]一覧を取り直せません";
const profileError = "[UNIT_TEST]プロフィールを取り直せません";
const sessionError = "[UNIT_TEST]セッションを取り直せません";
const joinedError = "[UNIT_TEST]参加中の一覧を取り直せません";
const folderKey = ["channel-folders"] as const;
const sessionKey = ["auth", "session"] as const;
const profileKey = ["profile", "me"] as const;
const joinedKey = ["channels", "list", { joined: true }] as const;

function watchOwnSidebar(names: readonly string[] = [own.name]) {
  return watchSidebarLinks(company.name, names);
}

function assertExactlyOneLink(watch: ReturnType<typeof watchOwnSidebar>) {
  expect(watch.commits()).toBeGreaterThan(0);
  expect(watch.violations).toEqual([]);
}

function assertOwnLinkInDepartment() {
  expect(ownSection().getByRole("link", { name: own.name })).toBeTruthy();
  expect(joinedSection().queryByRole("link", { name: own.name })).toBeNull();
}

it("#430 AC-1: T-07 最初の一覧を待つ間は参加中に出て、届くと自部署の欄へ移る", async () => {
  const folders = holdDisplayResponse(() => displayPage());
  const joined = holdDisplayResponse(() =>
    HttpResponse.json({ items: [own, company], nextCursor: null }),
  );
  respondFolderLists({ normal: folders.respond, manage: () => folderPage() });
  server.use(http.get("/api/channels", joined.respond));
  const watch = watchOwnSidebar();
  const { unmount } = renderFolderDisplay(
    <watch.Watch>
      <SidebarNav />
    </watch.Watch>,
  );

  try {
    await screen.findByText(departmentLabel());
    await waitFor(() => expect(folders.requests()).toBe(1));
    expect(ownSection().getByText(departmentLoading)).toBeTruthy();
    joined.release();
    await joinedSection().findByRole("link", { name: company.name });
    expect(joinedSection().getByRole("link", { name: own.name })).toBeTruthy();

    folders.release();
    await ownSection().findByRole("link", { name: own.name });
    assertOwnLinkInDepartment();
    assertExactlyOneLink(watch);
  } finally {
    unmount();
    folders.release();
    joined.release();
  }
});

it("#430 AC-1: T-08 初回の失敗後も再試行中は参加中に出て、回復すると自部署の欄へ移る", async () => {
  const folders = holdDisplayResponse(() => displayPage());
  const joined = holdDisplayResponse(() =>
    HttpResponse.json({ items: [own, company], nextCursor: null }),
  );
  respondFolderLists({
    normal: (_url, call) =>
      call === 1 ? folderFailure(503, folderError) : folders.respond(),
    manage: () => folderPage(),
  });
  server.use(http.get("/api/channels", joined.respond));
  const watch = watchOwnSidebar();
  const { client, unmount } = renderFolderDisplay(
    <watch.Watch>
      <SidebarNav />
    </watch.Watch>,
  );

  try {
    await screen.findByText(departmentLabel());
    expect((await ownSection().findByRole("alert")).textContent).toBe(
      folderError,
    );
    joined.release();
    await joinedSection().findByRole("link", { name: company.name });
    expect(joinedSection().getByRole("link", { name: own.name })).toBeTruthy();
    expect(ownSection().queryByRole("link", { name: own.name })).toBeNull();

    const refetch = client.refetchQueries({ queryKey: folderKey });
    await waitFor(() => expect(folders.requests()).toBe(1));
    await ownSection().findByText(departmentLoading);
    expect(joinedSection().getByRole("link", { name: own.name })).toBeTruthy();

    folders.release();
    await act(async () => {
      await refetch;
    });
    await ownSection().findByRole("link", { name: own.name });
    assertOwnLinkInDepartment();
    assertExactlyOneLink(watch);
  } finally {
    unmount();
    folders.release();
    joined.release();
    await client.cancelQueries();
  }
});

it("#430 AC-1: T-09 自部署の一覧の取り直しが失敗してもリンクの場所を保ち、回復すると警告を消す", async () => {
  respondChannels([own, company]);
  respondFolderLists({
    normal: (_url, call) =>
      call === 2 ? folderFailure(503, folderError) : displayPage(),
    manage: () => folderPage(),
  });
  const watch = watchOwnSidebar();
  const { client } = renderFolderDisplay(
    <watch.Watch>
      <SidebarNav />
    </watch.Watch>,
  );
  await screen.findByText(departmentLabel());
  await ownSection().findByRole("link", { name: own.name });
  await joinedSection().findByRole("link", { name: company.name });

  const refetch = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: folderKey });
    });
  await refetch();
  expect((await ownSection().findByRole("alert")).textContent).toBe(
    folderError,
  );
  assertOwnLinkInDepartment();

  await refetch();
  await waitFor(() => expect(ownSection().queryByRole("alert")).toBeNull());
  assertOwnLinkInDepartment();
  assertExactlyOneLink(watch);
});

it("#430 AC-1: T-10 プロフィールだけの取り直しが失敗しても自部署の見出しとリンクの場所を保つ", async () => {
  respondChannels([own, company]);
  respondFolderLists({
    normal: () => displayPage(),
    manage: () => folderPage(),
  });
  const watch = watchOwnSidebar();
  const { client } = renderFolderDisplay(
    <watch.Watch>
      <SidebarNav />
    </watch.Watch>,
  );
  await screen.findByText(departmentLabel());
  await ownSection().findByRole("link", { name: own.name });
  await joinedSection().findByRole("link", { name: company.name });
  server.use(
    http.get("/api/me/profile", () => folderFailure(503, profileError)),
  );

  await act(async () => {
    await client.refetchQueries({ queryKey: profileKey });
  });
  expect((await screen.findByRole("alert")).textContent).toBe(profileError);
  expect(ownSection().getByRole("alert").textContent).toBe(profileError);
  assertOwnLinkInDepartment();
  assertExactlyOneLink(watch);
});

function SidebarFetchStatus() {
  const folders = useIsFetching({ queryKey: folderKey });
  const profile = useIsFetching({ queryKey: profileKey });
  const session = useIsFetching({ queryKey: sessionKey });
  const joined = useIsFetching({ queryKey: joinedKey });
  return (
    <div hidden>
      <span data-testid="folders-fetching">{folders}</span>
      <span data-testid="profile-fetching">{profile}</span>
      <span data-testid="session-fetching">{session}</span>
      <span data-testid="joined-fetching">{joined}</span>
    </div>
  );
}

const responseOrder = ["folders", "profile", "session", "joined"] as const;
type SidebarRequest = (typeof responseOrder)[number];

function holdSidebarResponses(fail: boolean) {
  const responses = {
    folders: holdDisplayResponse(() =>
      fail ? folderFailure(503, folderError) : displayPage(),
    ),
    profile: holdDisplayResponse(() =>
      fail
        ? folderFailure(503, profileError)
        : HttpResponse.json({
            ...folderSession().user,
            legalName: "testuser_418_profile",
            avatarVersion: null,
            email: "testuser_418@example.com",
            extension: null,
            jobTitle: null,
            department: FOLDER_DEPARTMENT,
            status: { kind: "available", returnAt: null, message: null },
          }),
    ),
    session: holdDisplayResponse(() =>
      fail
        ? folderFailure(503, sessionError)
        : HttpResponse.json(folderSession()),
    ),
    joined: holdDisplayResponse(() =>
      fail
        ? folderFailure(503, joinedError)
        : HttpResponse.json({
            items: [own, company],
            nextCursor: null,
          }),
    ),
  };
  respondFolderLists({
    normal: responses.folders.respond,
    manage: () => folderPage(),
  });
  server.use(
    http.get("/api/me/profile", responses.profile.respond),
    http.get("/api/auth/session", responses.session.respond),
    http.get("/api/channels", ignoringSection(responses.joined.respond)),
  );
  return responses;
}

function assertSidebarAlerts(failed: ReadonlySet<SidebarRequest>) {
  const ownErrors = [
    failed.has("profile") ? profileError : null,
    failed.has("session")
      ? sessionError
      : failed.has("folders")
        ? folderError
        : null,
  ].filter((message) => message !== null);
  expect(
    ownSection()
      .queryAllByRole("alert")
      .map((alert) => alert.textContent),
  ).toEqual(ownErrors);
  expect(
    joinedSection()
      .queryAllByRole("alert")
      .map((alert) => alert.textContent),
  ).toEqual(failed.has("joined") ? [joinedError] : []);
}

it.each([
  { event: "focus", direction: "一覧から", order: responseOrder },
  {
    event: "focus",
    direction: "参加中から",
    order: [...responseOrder].reverse(),
  },
  { event: "online", direction: "一覧から", order: responseOrder },
  {
    event: "online",
    direction: "参加中から",
    order: [...responseOrder].reverse(),
  },
])(
  "#430 AC-1: T-11 $event で全取得を取り直し、$direction 順に失敗と回復が届いても自部署の行を保つ",
  async ({ event, order }) => {
    respondChannels([own, company]);
    respondFolderLists({
      normal: () => displayPage(),
      manage: () => folderPage(),
    });
    const watch = watchOwnSidebar();
    const client = displayClient(true);
    const wasOnline = onlineManager.isOnline();
    const held: ReturnType<typeof holdSidebarResponses>[] = [];
    const failed = new Set<SidebarRequest>();
    const { unmount } = renderFolderDisplay(
      <watch.Watch>
        <SidebarNav />
        <SidebarFetchStatus />
      </watch.Watch>,
      client,
    );

    try {
      await screen.findByText(departmentLabel());
      await ownSection().findByRole("link", { name: own.name });
      await joinedSection().findByRole("link", { name: company.name });
      await waitFor(() => expect(client.isFetching()).toBe(0));

      for (const fail of [true, false]) {
        const responses = holdSidebarResponses(fail);
        held.push(responses);
        act(() => {
          const setAvailable =
            event === "focus"
              ? (available: boolean) => focusManager.setFocused(available)
              : (available: boolean) => onlineManager.setOnline(available);
          setAvailable(false);
          setAvailable(true);
        });
        await waitFor(() => {
          for (const request of order) {
            expect(responses[request].requests()).toBe(1);
            expect(screen.getByTestId(`${request}-fetching`).textContent).toBe(
              "1",
            );
          }
        });
        for (const request of order) {
          responses[request].release();
          if (fail) failed.add(request);
          else failed.delete(request);
          await waitFor(() => {
            expect(screen.getByTestId(`${request}-fetching`).textContent).toBe(
              "0",
            );
            assertSidebarAlerts(failed);
            assertOwnLinkInDepartment();
          });
        }
      }
      assertExactlyOneLink(watch);
    } finally {
      unmount();
      for (const responses of held) {
        for (const request of responseOrder) responses[request].release();
      }
      try {
        await client.cancelQueries();
      } finally {
        focusManager.setFocused(undefined);
        onlineManager.setOnline(wasOnline);
      }
    }
  },
);

it("#430 AC-1: T-12 異動先の一覧を待つ間は両部署が参加中にあり、届くと異動先のリンクが移る", async () => {
  const destination = { ...other, departmentId: OTHER_FOLDER_DEPARTMENT.id };
  respondChannels([own, destination, company]);
  const folders = holdDisplayResponse(() =>
    folderPage([
      channelFolder(430, {
        channels: [
          folderChannel(430, {
            id: destination.id,
            name: destination.name,
          }),
        ],
      }),
    ]),
  );
  respondFolderLists({
    normal: (url) =>
      url.pathname.includes(OTHER_FOLDER_DEPARTMENT.id)
        ? folders.respond()
        : displayPage(),
    manage: () => folderPage(),
  });
  const watch = watchOwnSidebar([own.name, destination.name]);
  const { client, unmount } = renderFolderDisplay(
    <watch.Watch>
      <SidebarNav />
    </watch.Watch>,
  );

  try {
    await screen.findByText(departmentLabel());
    await ownSection().findByRole("link", { name: own.name });
    await joinedSection().findByRole("link", { name: company.name });

    respondFolderProfile(OTHER_FOLDER_DEPARTMENT);
    await act(async () => {
      await client.refetchQueries({ queryKey: profileKey });
    });
    const destinationLabel = departmentLabel(OTHER_FOLDER_DEPARTMENT.name);
    await screen.findByText(destinationLabel);
    const newSection = within(sectionOf(destinationLabel));
    expect(newSection.getByText(departmentLoading)).toBeTruthy();
    await waitFor(() => expect(folders.requests()).toBe(1));
    expect(joinedSection().getByRole("link", { name: own.name })).toBeTruthy();
    expect(
      joinedSection().getByRole("link", { name: destination.name }),
    ).toBeTruthy();

    folders.release();
    await newSection.findByRole("link", { name: destination.name });
    expect(joinedSection().getByRole("link", { name: own.name })).toBeTruthy();
    expect(
      joinedSection().queryByRole("link", { name: destination.name }),
    ).toBeNull();
    assertExactlyOneLink(watch);
  } finally {
    unmount();
    folders.release();
    await client.cancelQueries();
  }
});

it("#430 AC-1: T-13 自部署の通常用一覧は初回もキャッシュから描き直すときも1回だけ要求する", async () => {
  respondChannels([own, company]);
  const reads = respondFolderLists({
    normal: () => displayPage(),
    manage: () => folderPage(),
  });
  const countReads = () =>
    reads.filter(
      (url) =>
        url.pathname ===
          `/api/departments/${FOLDER_DEPARTMENT.id}/channel-folders` &&
        [null, "normal"].includes(url.searchParams.get("view")),
    ).length;
  const client = displayClient();
  const first = renderFolderDisplay(<SidebarNav />, client);
  await screen.findByText(departmentLabel());
  await ownSection().findByRole("link", { name: own.name });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(countReads()).toBe(1);
  first.unmount();

  const folders = holdDisplayResponse(() => displayPage());
  const remountReads = respondFolderLists({
    normal: folders.respond,
    manage: () => folderPage(),
  });
  const remount = renderFolderDisplay(<SidebarNav />, client);
  try {
    await ownSection().findByRole("link", { name: own.name });
    await waitFor(() => expect(folders.requests()).toBeGreaterThan(0));
    folders.release();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(
      remountReads.map((url) => [
        url.pathname,
        url.searchParams.get("view") ?? "normal",
      ]),
    ).toEqual([
      [`/api/departments/${FOLDER_DEPARTMENT.id}/channel-folders`, "normal"],
    ]);
  } finally {
    remount.unmount();
    folders.release();
    await client.cancelQueries();
  }
});

it("#430 AC-3: T-17 2つの続きのボタンは別の名前を持ち、それぞれの一覧だけを取得する", async () => {
  const folderReads = respondFolderLists({
    normal: (url) =>
      url.searchParams.has("cursor")
        ? folderPage([channelFolder(430, { name: "[UNIT_TEST]自部署の続き" })])
        : { ...displayPage(), nextCursor: "test_folders_next" },
    manage: () => folderPage(),
  });
  const joinedCursors: (string | null)[] = [];
  server.use(
    http.get(
      "/api/channels",
      ignoringSection(({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        joinedCursors.push(cursor);
        return HttpResponse.json(
          cursor === null
            ? { items: [own, company], nextCursor: "test_joined_next" }
            : { items: [other], nextCursor: null },
        );
      }),
    ),
  );
  const { user } = renderFolderDisplay(<SidebarNav />);
  const departmentMore = await screen.findByRole("button", {
    name: "自部署のチャンネルをさらに表示",
  });
  const joinedMore = await screen.findByRole("button", {
    name: "さらに表示",
  });
  const folderCursors = () =>
    folderReads.map((url) => url.searchParams.get("cursor"));

  await user.click(departmentMore);
  await ownSection().findByText("[UNIT_TEST]自部署の続き");
  expect(folderCursors()).toEqual([null, "test_folders_next"]);
  expect(joinedCursors).toEqual([null]);

  await user.click(joinedMore);
  await joinedSection().findByRole("link", { name: other.name });
  expect(joinedCursors).toEqual([null, "test_joined_next"]);
  expect(folderCursors()).toEqual([null, "test_folders_next"]);
});

it("#430 AC-1: T-19 自部署の後続ページを取得するまで、そこにある参加中のリンクを参加中の欄に残す", async () => {
  const later = folderChannel(432, { name: "[UNIT_TEST]後続フォルダの参加中" });
  const laterJoined = channelItem("432", {
    ...later,
    roomId: later.id,
    departmentId: FOLDER_DEPARTMENT.id,
    departmentName: FOLDER_DEPARTMENT.name,
  });
  respondChannels([own, laterJoined, company]);
  const cursor = "test_cursor_folder_21";
  const pages = respondFolderLists({
    normal: (url, call) => {
      if (!url.searchParams.has("cursor")) {
        return folderPage(
          Array.from({ length: 20 }, (_, index) =>
            channelFolder(index + 1, {
              channels: index === 0 ? [DISPLAY_JOINED] : [],
            }),
          ),
          [],
          { nextCursor: cursor },
        );
      }
      return call === 2
        ? folderFailure(503, folderError)
        : folderPage([channelFolder(21, { channels: [later] })]);
    },
    manage: () => folderPage(),
  });
  const watch = watchOwnSidebar([own.name, later.name]);
  const { user } = renderFolderDisplay(
    <watch.Watch>
      <SidebarNav />
    </watch.Watch>,
  );

  await screen.findByText(departmentLabel());
  await ownSection().findByRole("link", { name: own.name });
  await joinedSection().findByRole("link", { name: company.name });
  expect(joinedSection().getByRole("link", { name: later.name })).toBeTruthy();
  expect(ownSection().queryByRole("link", { name: later.name })).toBeNull();

  const more = { name: "自部署のチャンネルをさらに表示" };
  await user.click(ownSection().getByRole("button", more));
  expect((await ownSection().findByRole("alert")).textContent).toBe(
    folderError,
  );
  expect(joinedSection().getByRole("link", { name: later.name })).toBeTruthy();
  expect(ownSection().queryByRole("link", { name: later.name })).toBeNull();
  expect(ownSection().getByRole("link", { name: own.name })).toBeTruthy();

  await user.click(ownSection().getByRole("button", more));
  await ownSection().findByRole("link", { name: later.name });
  expect(joinedSection().queryByRole("link", { name: later.name })).toBeNull();
  expect(ownSection().queryByRole("alert")).toBeNull();
  expect(pages.map((url) => url.searchParams.get("cursor"))).toEqual([
    null,
    cursor,
    cursor,
  ]);
  assertExactlyOneLink(watch);
});
