// #483 AC-1・AC-2（7-2 AC-5①②）: サイドバーの「他部署」の欄。表示の状態・参加中の欄との重複・異動・資格の喪失を確かめる。
// データは架空のもの（[E2E_TEST]、testuser_）。
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authKeys } from "./features/auth";
import { createUnauthenticatedHandler } from "./features/auth/unauthenticated-handler";
import { ChannelSidebarSections } from "./features/channel-folders";
import { channelKeys } from "./features/channels";
import { profileKeys } from "./features/profile";
import { setUnauthenticatedHandler } from "./services/api-client";
import {
  FOLDER_ADMIN,
  FOLDER_DEPARTMENT,
  deferredFolderResponse,
  folderChannel,
  folderPage,
  respondFolderLists,
  respondFolderProfile,
  respondFolderSession,
} from "./test/channel-folder-handlers";
import {
  displayClient,
  displayLinkClassName,
  linkNames,
  renderFolderDisplay,
  sectionOf,
} from "./test/channel-folder-display-harness";
import { channelItem, type ChannelItem } from "./test/channel-handlers";
import { respondUnread } from "./test/unread-handlers";
import { server } from "./test/server";

const DEPT_B = { id: "test_department_b", name: "[E2E_TEST]開発部" };
const DEPT_C = { id: "test_department_c", name: "[E2E_TEST]総務部" };

type OtherItem = ChannelItem & { departmentIsActive: boolean };

function announcement(
  n: string,
  department: { id: string; name: string },
  changes: Partial<OtherItem> = {},
): OtherItem {
  return {
    ...channelItem(n, {
      name: `${department.name}のお知らせ`,
      departmentId: department.id,
      departmentName: department.name,
    }),
    departmentIsActive: true,
    ...changes,
  };
}

const OF_A = announcement("001", FOLDER_DEPARTMENT);
const OF_B = announcement("002", DEPT_B, { joined: true });
const OF_C = announcement("003", DEPT_C, { departmentIsActive: false });
const COMPANY = channelItem("004", {
  name: "[E2E_TEST]会社の参加中",
  joined: true,
});
const C_LINK = `${OF_C.name}（無効）`;

type Page = { items: OtherItem[]; nextCursor: string | null };
type Others = (
  cursor: string | null,
  call: number,
) => Page | Response | Promise<Page | Response>;

const page = (items: OtherItem[], nextCursor: string | null = null): Page => ({
  items,
  nextCursor,
});
const failure = (status: number, code = "INTERNAL_ERROR") =>
  HttpResponse.json(
    { code, message: "[E2E_TEST]取得に失敗しました" },
    { status },
  );

function respondSidebar(joined: ChannelItem[], others: Others) {
  const calls: URL[] = [];
  server.use(
    http.get("/api/channels", async ({ request }) => {
      const url = new URL(request.url);
      if (url.searchParams.get("section") === null)
        return HttpResponse.json({
          items: joined.map(({ ...item }) => {
            delete (item as Partial<OtherItem>).departmentIsActive;
            return item;
          }),
          nextCursor: null,
        });
      calls.push(url);
      const result = await others(url.searchParams.get("cursor"), calls.length);
      return result instanceof Response ? result : HttpResponse.json(result);
    }),
  );
  return calls;
}

function renderSidebar(client = displayClient(), onNavigate?: () => void) {
  return renderFolderDisplay(
    <ChannelSidebarSections
      linkClassName={displayLinkClassName}
      {...(onNavigate === undefined ? {} : { onNavigate })}
    />,
    client,
  );
}

const heading = () => screen.queryByText("他部署", { exact: true });
const section = () => sectionOf("他部署");
const joinedSection = () => sectionOf("参加中のチャンネル");
const reload = () =>
  within(section()).getByRole("button", { name: "もう一度読み込む" });
const more = () =>
  within(section()).getByRole("button", {
    name: "他部署のお知らせをさらに表示",
  });

beforeEach(() => {
  respondFolderSession();
  respondFolderProfile();
});
afterEach(() => setUnauthenticatedHandler(() => undefined));

it("#483 AC-1: FE-01 他部署のお知らせを「他部署」に出し、無効な部署には（無効）を添えて開けるリンクにする", async () => {
  const calls = respondSidebar([], () => page([OF_B, OF_C]));
  renderSidebar();
  const link = await screen.findByRole("link", { name: OF_B.name });
  expect(link.getAttribute("href")).toBe(`/channels/${OF_B.id}`);
  expect(screen.getByRole("link", { name: C_LINK }).getAttribute("href")).toBe(
    `/channels/${OF_C.id}`,
  );
  expect(linkNames(section())).toEqual([OF_B.name, C_LINK]);
  expect(calls[0]?.searchParams.get("section")).toBe(
    "otherDepartmentAnnouncements",
  );
  // 行があり続きが無いときは、「ありません」も「さらに表示」も出さない
  expect(
    within(section()).queryByText("他部署のお知らせはありません"),
  ).toBeNull();
  expect(within(section()).queryByRole("button")).toBeNull();
});

it("#483 AC-1: FE-01b 未読の件数は参加しているものだけに出し、未読の取得に失敗している間は出さず、回復したら出す", async () => {
  const unread = respondUnread({
    counts: { [OF_B.roomId]: 3, [OF_C.roomId]: 5 },
  });
  respondSidebar([], () => page([OF_B, OF_C]));
  const { client } = renderSidebar();
  await screen.findByRole("link", { name: `${OF_B.name} 未読 3件` });
  expect(screen.getByRole("link", { name: C_LINK })).toBeTruthy();
  unread.failList = { status: 500, times: 1 };
  await act(() => client.refetchQueries({ queryKey: ["unread"] }));
  await screen.findByRole("link", { name: OF_B.name });
  expect(
    screen.queryByRole("link", { name: `${OF_B.name} 未読 3件` }),
  ).toBeNull();
  await act(() => client.refetchQueries({ queryKey: ["unread"] }));
  await screen.findByRole("link", { name: `${OF_B.name} 未読 3件` });
});

it("#483 AC-1: FE-02 読み込み中の後、0件なら「他部署のお知らせはありません」を出す", async () => {
  const gate = deferredFolderResponse();
  respondSidebar([], async () => {
    await gate.promise;
    return page([]);
  });
  renderSidebar();
  await waitFor(() => expect(heading()).not.toBeNull());
  expect(within(section()).getByText("読み込み中です")).toBeTruthy();
  gate.release();
  await within(section()).findByText("他部署のお知らせはありません");
  expect(within(section()).queryByRole("alert")).toBeNull();
});

it("#483 AC-2: FE-02b 所属が無い利用者には欄も要求も出さない", async () => {
  respondFolderProfile(null);
  const calls = respondSidebar([COMPANY], () => page([OF_B]));
  renderSidebar();
  await screen.findByRole("link", { name: COMPANY.name });
  await waitFor(() =>
    expect(screen.queryByText("自部署のチャンネルを読み込み中です")).toBeNull(),
  );
  expect(heading()).toBeNull();
  expect(calls).toHaveLength(0);
});

it("#483 AC-2: FE-02c 最初の取得の失敗は欄の中に出し、参加中の行はそのまま残す。「もう一度読み込む」で回復する", async () => {
  let fail = true;
  respondSidebar([OF_B, COMPANY], () => (fail ? failure(500) : page([OF_B])));
  const { user } = renderSidebar();
  await waitFor(() => expect(heading()).not.toBeNull());
  await within(section()).findByRole("alert");
  expect(
    within(section()).queryByText("他部署のお知らせはありません"),
  ).toBeNull();
  await within(joinedSection()).findByRole("link", { name: OF_B.name });
  fail = false;
  await user.click(reload());
  await within(section()).findByRole("link", { name: OF_B.name });
  expect(within(section()).queryByRole("alert")).toBeNull();
  expect(
    within(joinedSection()).queryByRole("link", { name: OF_B.name }),
  ).toBeNull();
});

it.each([
  ["サーバーの失敗", () => failure(500)],
  ["通信の失敗", () => HttpResponse.error()],
])(
  "#483 AC-1: FE-02d 取り直しの%sでは読み込み済みの行を残し、「もう一度読み込む」を出す",
  async (_label, broken) => {
    let fail = false;
    respondSidebar([], () => (fail ? broken() : page([OF_B])));
    const { client } = renderSidebar();
    await screen.findByRole("link", { name: OF_B.name });
    fail = true;
    await act(() => client.refetchQueries({ queryKey: channelKeys.all }));
    await within(section()).findByRole("alert");
    expect(
      within(section()).getByRole("link", { name: OF_B.name }),
    ).toBeTruthy();
    expect(reload()).toBeTruthy();
  },
);

it("#483 AC-2: FE-03 欄に出した行だけを参加中から除く。続きは、失敗している間は参加中に残り、読めたら1件だけ移る", async () => {
  const later = announcement("005", DEPT_C, {
    name: "[E2E_TEST]後のページのお知らせ",
    joined: true,
  });
  let failNext = true;
  const calls = respondSidebar([OF_B, later, COMPANY], (cursor) => {
    if (cursor === null) return page([OF_B], "test_next");
    return failNext ? failure(500) : page([later]);
  });
  const { user } = renderSidebar();
  await screen.findByRole("link", { name: COMPANY.name });
  await screen.findByText("他部署", { exact: true });
  await within(section()).findByRole("link", { name: OF_B.name });
  expect(screen.getAllByRole("link", { name: OF_B.name })).toHaveLength(1);
  within(joinedSection()).getByRole("link", { name: later.name });
  await user.click(more());
  await within(section()).findByRole("alert");
  // 失敗している間は「もう一度読み込む」だけを出す
  expect(
    within(section()).queryByRole("button", {
      name: "他部署のお知らせをさらに表示",
    }),
  ).toBeNull();
  expect(within(section()).getByRole("link", { name: OF_B.name })).toBeTruthy();
  expect(screen.getAllByRole("link", { name: later.name })).toHaveLength(1);
  within(joinedSection()).getByRole("link", { name: later.name });
  failNext = false;
  await user.click(reload());
  await waitFor(() => expect(calls.length).toBeGreaterThan(2));
  if (screen.queryByRole("button", { name: "他部署のお知らせをさらに表示" }))
    await user.click(more());
  await within(section()).findByRole("link", { name: later.name });
  expect(screen.getAllByRole("link", { name: later.name })).toHaveLength(1);
  expect(
    within(joinedSection()).queryByRole("link", { name: later.name }),
  ).toBeNull();
  expect(calls.map((url) => url.searchParams.get("cursor"))).toContain(
    "test_next",
  );
});

it.each(["新しい応答が先", "古い応答が先"])(
  "#483 AC-1・AC-2: FE-04 開いたまま本人の所属が変わると取り直し、前の所属の結果を使わない（%s）",
  async (order) => {
    const gates = {
      old: deferredFolderResponse(),
      next: deferredFolderResponse(),
    };
    let department = "a";
    respondFolderLists({
      normal: (url) =>
        folderPage(
          [],
          url.pathname.includes(DEPT_B.id)
            ? [
                folderChannel(2, {
                  id: OF_B.id,
                  name: OF_B.name,
                  purpose: "announcement",
                }),
              ]
            : [],
          { canManage: false },
        ),
      manage: () => folderPage(),
    });
    const calls = respondSidebar([], async (cursor, call) => {
      if (department === "a") {
        if (cursor === null) return page([OF_B], "test_old");
        await gates.old.promise;
        return page([OF_B]);
      }
      await gates.next.promise;
      expect(call).toBeGreaterThan(1);
      return page([OF_A]);
    });
    const { client, user } = renderSidebar();
    await within(
      await screen.findByText("他部署").then(() => section()),
    ).findByRole("link", { name: OF_B.name });
    // 続きを取得している途中で異動する
    await user.click(more());
    await waitFor(() => expect(calls).toHaveLength(2));
    department = "b";
    respondFolderProfile(DEPT_B);
    await act(() => client.refetchQueries({ queryKey: profileKeys.me }));
    await waitFor(() => expect(calls).toHaveLength(3));
    // 前の所属のページは、新しい所属の結果として出さない
    expect(
      within(section()).queryByRole("link", { name: OF_B.name }),
    ).toBeNull();
    if (order === "新しい応答が先") {
      gates.next.release();
      await within(section()).findByRole("link", { name: OF_A.name });
      gates.old.release();
    } else {
      gates.old.release();
      gates.next.release();
    }
    await within(section()).findByRole("link", { name: OF_A.name });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(linkNames(section())).toEqual([OF_A.name]);
    expect(screen.getAllByRole("link", { name: OF_B.name })).toHaveLength(1);
  },
);

it("#483 AC-1: FE-05 続きの取得が 401 になったら、古い項目と未読を出さず、遅い 200 で戻らない", async () => {
  respondUnread({ counts: { [OF_B.roomId]: 3 } });
  const gate = deferredFolderResponse();
  const calls = respondSidebar([], async (cursor) => {
    if (cursor === null) return page([OF_B], "test_next");
    await gate.promise;
    return page([OF_C]);
  });
  const client = displayClient();
  const navigate = vi.fn();
  setUnauthenticatedHandler(
    createUnauthenticatedHandler({
      queryClient: client,
      navigate,
      currentPath: () => "/",
    }),
  );
  const { user } = renderSidebar(client);
  await screen.findByRole("link", { name: `${OF_B.name} 未読 3件` });
  await user.click(more());
  await waitFor(() => expect(calls).toHaveLength(2));
  server.use(
    http.get("/api/auth/session", () => failure(401, "UNAUTHENTICATED")),
    http.get("/api/me/unread", () => failure(401, "UNAUTHENTICATED")),
  );
  await act(() => client.refetchQueries({ queryKey: ["unread"] }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/login"));
  await waitFor(() => expect(heading()).toBeNull());
  gate.release();
  await waitFor(() =>
    expect(client.isFetching({ queryKey: channelKeys.all })).toBe(0),
  );
  expect(
    screen.queryByRole("link", { name: new RegExp("お知らせ") }),
  ).toBeNull();
  expect(heading()).toBeNull();
});

it("#483 AC-1: FE-05b この欄の取得そのものが 401 なら、読み込み済みの行を残さない", async () => {
  let lost = false;
  respondSidebar([], () =>
    lost ? failure(401, "UNAUTHENTICATED") : page([OF_B]),
  );
  const { client } = renderSidebar();
  await screen.findByRole("link", { name: OF_B.name });
  lost = true;
  await act(() => client.refetchQueries({ queryKey: channelKeys.all }));
  await waitFor(() =>
    expect(screen.queryByRole("link", { name: OF_B.name })).toBeNull(),
  );
});

it("#483 AC-1: FE-05c 利用者が替わったら、前の利用者の行を出さず、前の利用者の遅い 200 も使わない", async () => {
  const gate = deferredFolderResponse();
  let user2 = false;
  const calls = respondSidebar([], async (cursor) => {
    if (user2) return page([OF_A]);
    if (cursor === null) return page([OF_B], "test_next");
    await gate.promise;
    return page([OF_C]);
  });
  const { client, user } = renderSidebar();
  await screen.findByRole("link", { name: OF_B.name });
  await user.click(more());
  await waitFor(() => expect(calls).toHaveLength(2));
  user2 = true;
  respondFolderSession([], FOLDER_ADMIN);
  respondFolderProfile(DEPT_C, FOLDER_ADMIN);
  act(() => {
    client.setQueryData(authKeys.session, {
      user: FOLDER_ADMIN,
      permissions: [],
      mustChangePassword: false,
      reauthenticatedAt: null,
    });
  });
  expect(screen.queryByRole("link", { name: OF_B.name })).toBeNull();
  await act(() => client.refetchQueries({ queryKey: profileKeys.me }));
  await screen.findByRole("link", { name: OF_A.name });
  gate.release();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(linkNames(section())).toEqual([OF_A.name]);
});

it("#483 AC-1: FE-06 部署の作成・改名・無効化の後の取り直し（チャンネルのキー）で、開いたまま反映する", async () => {
  let rows = [OF_B];
  respondSidebar([], () => page(rows));
  const { client } = renderSidebar();
  await screen.findByRole("link", { name: OF_B.name });
  rows = [{ ...OF_B, departmentIsActive: false }, OF_C];
  await act(() => client.invalidateQueries({ queryKey: channelKeys.all }));
  await screen.findByRole("link", {
    name: `${OF_B.name}（無効）`,
  });
  expect(screen.getByRole("link", { name: C_LINK })).toBeTruthy();
});

it("#483 AC-2: FE-07 並びは自部署 → 参加中 → 他部署で、リンクを押すと onNavigate を呼ぶ", async () => {
  respondSidebar([COMPANY], () => page([OF_B]));
  const onNavigate = vi.fn();
  const { user } = renderSidebar(displayClient(), onNavigate);
  const link = await screen.findByRole("link", { name: OF_B.name });
  await screen.findByRole("link", { name: COMPANY.name });
  const own = screen.getByText(
    `自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`,
  );
  const joined = screen.getByText("参加中のチャンネル");
  const other = screen.getByText("他部署", { exact: true });
  expect(own.compareDocumentPosition(joined)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(joined.compareDocumentPosition(other)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await user.click(link);
  expect(onNavigate).toHaveBeenCalledTimes(1);
});
