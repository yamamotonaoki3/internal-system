import { act, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { beforeEach, expect, it } from "vitest";
import { OwnDepartmentChannelsSection } from "./components/OwnDepartmentChannelsSection";
import {
  FOLDER_ADMIN,
  FOLDER_DEPARTMENT,
  deferredFolderResponse,
  folderFailure,
  folderPage,
  respondFolderLists,
  respondFolderProfile,
  respondFolderSession,
} from "../../test/channel-folder-handlers";
import {
  DISPLAY_JOINED,
  DISPLAY_PUBLIC,
  displayLinkClassName,
  displayPage,
  renderFolderDisplay,
  sectionOf,
} from "../../test/channel-folder-display-harness";
import { respondUnread } from "../../test/unread-handlers";
import { server } from "../../test/server";

beforeEach(() => {
  respondFolderSession();
  respondFolderProfile();
});
const section = () => (
  <OwnDepartmentChannelsSection linkClassName={displayLinkClassName} />
);

it("#419 2-7 AC-2: FE-06 自部署の見出しを1つの文字列で出し、h1・h2にしない", async () => {
  respondFolderLists({
    normal: () => displayPage(),
    manage: () => folderPage(),
  });
  renderFolderDisplay(section());
  const label = `自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`;
  const heading = await screen.findByText(label, { exact: true });
  expect(heading.tagName).toBe("P");
  expect(heading.childElementCount).toBe(0);
  expect(sectionOf(label).textContent).toContain(label);
  await screen.findByRole("link", { name: DISPLAY_JOINED.name });
});

it("#419 2-7 AC-2: FE-06 所属なしなら自部署の欄もフォルダの要求も無い", async () => {
  respondFolderProfile(null);
  const reads = respondFolderLists();
  const { client } = renderFolderDisplay(section());
  await waitFor(() =>
    expect(client.getQueryState(["profile", "me"])?.status).toBe("success"),
  );
  expect(screen.queryByText(/^自部署のチャンネル/)).toBeNull();
  expect(reads).toEqual([]);
});

it("#419 2-7 AC-2: FE-06 プロフィール取得中は読み込み中を出し、失敗は欄の中のalertで知らせる", async () => {
  const gate = deferredFolderResponse();
  server.use(
    http.get("/api/me/profile", async () => {
      await gate.promise;
      return folderFailure(503, "[UNIT_TEST]プロフィールを取得できません");
    }),
  );
  renderFolderDisplay(section());
  try {
    expect(
      await screen.findByText("自部署のチャンネルを読み込み中です", {
        exact: true,
      }),
    ).toBeTruthy();
    expect(screen.queryByText("読み込み中です", { exact: true })).toBeNull();
  } finally {
    gate.release();
  }
  expect((await screen.findByRole("alert")).textContent).toContain(
    "[UNIT_TEST]プロフィールを取得できません",
  );
  expect(screen.queryByText("チャンネルはありません")).toBeNull();
});

it("#419 2-7 AC-2: FE-07 参加中だけ未読を表示し、成功→失敗→回復で古い件数を隠して戻す", async () => {
  respondFolderLists({
    normal: () => displayPage(),
    manage: () => folderPage(),
  });
  const unread = respondUnread({
    counts: { [DISPLAY_JOINED.id]: 7, [DISPLAY_PUBLIC.id]: 9 },
  });
  const { client } = renderFolderDisplay(section());
  await screen.findByRole("link", { name: `${DISPLAY_JOINED.name} 未読 7件` });
  expect(
    screen.getByRole("link", { name: DISPLAY_PUBLIC.name }).textContent,
  ).toBe(DISPLAY_PUBLIC.name);
  unread.failList = { status: 503, times: 100 };
  await act(async () => {
    await client.refetchQueries({ queryKey: ["unread"] });
  });
  await waitFor(() =>
    expect(
      screen.getByRole("link", { name: DISPLAY_JOINED.name }).textContent,
    ).toBe(DISPLAY_JOINED.name),
  );
  expect(screen.queryByText("7")).toBeNull();
  expect(screen.queryByText("9")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.queryByText(
      "未読の件数を取得できません。しばらくすると自動で取り直します",
    ),
  ).toBeNull();
  unread.failList.times = 0;
  unread.counts.set(DISPLAY_JOINED.id, 3);
  await act(async () => {
    await client.refetchQueries({ queryKey: ["unread"] });
  });
  await screen.findByRole("link", { name: `${DISPLAY_JOINED.name} 未読 3件` });
  expect(
    screen.getByRole("link", { name: DISPLAY_PUBLIC.name }).textContent,
  ).toBe(DISPLAY_PUBLIC.name);
});

it.each([true, false])(
  "#419 2-7 AC-1: FE-08 canManage=%sだけで管理入口を出し分け、自部署のscopeを指す",
  async (canManage) => {
    respondFolderLists({
      normal: () => displayPage(canManage),
      manage: () => folderPage(),
    });
    renderFolderDisplay(section());
    await screen.findByRole("link", { name: DISPLAY_JOINED.name });
    if (canManage)
      expect(
        screen
          .getByRole("link", { name: "フォルダを管理" })
          .getAttribute("href"),
      ).toBe(`/channel-folders?scope=${FOLDER_DEPARTMENT.id}`);
    else
      expect(screen.queryByRole("link", { name: "フォルダを管理" })).toBeNull();
  },
);

it("#430 AC-1: T-05 プロフィールの取り直しに失敗しても自部署の見出しと行を残す", async () => {
  respondFolderLists({
    normal: () => displayPage(),
    manage: () => folderPage(),
  });
  const { client } = renderFolderDisplay(section());
  await screen.findByRole("link", { name: DISPLAY_JOINED.name });
  const message = "[UNIT_TEST]プロフィールを取り直せません";
  server.use(http.get("/api/me/profile", () => folderFailure(503, message)));
  const refetch = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: ["profile", "me"] });
    });
  await refetch();
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  const ownSection = within(
    sectionOf(`自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`),
  );
  expect(ownSection.getAllByRole("alert")).toHaveLength(1);
  expect(
    ownSection.getByRole("link", { name: DISPLAY_JOINED.name }),
  ).toBeTruthy();

  respondFolderProfile();
  await refetch();
  await waitFor(() => expect(ownSection.queryByRole("alert")).toBeNull());
  expect(
    ownSection.getByRole("link", { name: DISPLAY_JOINED.name }),
  ).toBeTruthy();
});

it("#430 AC-1: T-06 取り直しに失敗しても別の利用者のプロフィールから自部署の一覧を取得しない", async () => {
  respondFolderProfile(FOLDER_DEPARTMENT, FOLDER_ADMIN);
  const reads = respondFolderLists({
    normal: () => displayPage(),
    manage: () => folderPage(),
  });
  const { client } = renderFolderDisplay(section());
  const key = ["profile", "me"];
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(client.getQueryData(key)).toMatchObject({ id: FOLDER_ADMIN.id });
  const message = "[UNIT_TEST]プロフィールを取り直せません";
  server.use(http.get("/api/me/profile", () => folderFailure(503, message)));

  await act(async () => {
    await client.refetchQueries({ queryKey: key });
  });
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(client.getQueryData(key)).toMatchObject({ id: FOLDER_ADMIN.id });
  expect(
    screen.queryByText(`自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`),
  ).toBeNull();
  expect(screen.queryByRole("link", { name: DISPLAY_JOINED.name })).toBeNull();
  expect(reads).toEqual([]);
});

it.each([
  {
    subject: "プロフィール",
    path: "/api/me/profile",
    key: ["profile", "me"],
    recover: () => respondFolderProfile(null),
  },
  {
    subject: "セッション",
    path: "/api/auth/session",
    key: ["auth", "session"],
    recover: respondFolderSession,
  },
])(
  "#430 AC-1: T-20 所属なしでも$subject の取り直しが失敗した間は警告を出し、フォルダを要求しない",
  async ({ subject, path, key, recover }) => {
    respondFolderProfile(null);
    const reads = respondFolderLists({
      normal: () => displayPage(),
      manage: () => folderPage(),
    });
    const { client } = renderFolderDisplay(section());
    await waitFor(() =>
      expect(client.getQueryData(["profile", "me"])).toMatchObject({
        department: null,
      }),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await waitFor(() =>
      expect(screen.queryByText(/^自部署のチャンネル/)).toBeNull(),
    );
    expect(screen.queryByRole("alert")).toBeNull();

    const message = `[UNIT_TEST]${subject}を取り直せません`;
    server.use(http.get(path, () => folderFailure(503, message)));
    const refetch = () =>
      act(async () => {
        await client.refetchQueries({ queryKey: key });
      });
    await refetch();
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(
      screen.queryByRole("link", { name: DISPLAY_JOINED.name }),
    ).toBeNull();

    recover();
    await refetch();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByText(/^自部署のチャンネル/)).toBeNull();
    expect(reads).toEqual([]);
  },
);
