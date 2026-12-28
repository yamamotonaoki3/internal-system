// #483 AC-1・AC-2（7-2 AC-5①②）: サイドバーの「他部署」の欄。表示の状態・参加中の欄との重複・異動・資格の喪失を確かめる。
// データは架空のもの（[E2E_TEST]、testuser_）。
import { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ComponentType } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  authKeys,
  installUserSwitchGuard,
  publishSession,
} from "./features/auth";
import { createUnauthenticatedHandler } from "./features/auth/unauthenticated-handler";
import { SidebarNav } from "./features/app-shell/SidebarNav";
import { ChannelSidebarSections } from "./features/channel-folders";
import {
  cancelFirstOtherAnnouncements,
  channelKeys,
  useJoinChannel,
} from "./features/channels";
import { useDepartmentMutations } from "./features/departments/useDepartmentMutations";
import { profileKeys } from "./features/profile";
import { unreadKeys } from "./features/unread";
import { setUnauthenticatedHandler } from "./services/api-client";
import {
  FOLDER_ADMIN,
  FOLDER_DEPARTMENT,
  FOLDER_OWNER,
  FOLDER_PERMISSION,
  deferredFolderResponse,
  folderChannel,
  folderPage,
  folderSession,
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
import { createRenderWatch } from "./test/render-watch";
import { respondUnread } from "./test/unread-handlers";
import { server } from "./test/server";

// 部署の書き込みは再認証を挟む。この試験では再認証の画面を出さずに送り、挟んだ操作の名前と送った順を記録する
const writeLog = vi.hoisted(() => [] as string[]);
vi.mock("./features/auth/hooks/useReauth", () => ({
  useReauth: () => ({
    withReauth: <T,>(title: string, send: () => Promise<T>) => {
      writeLog.push(`再認証:${title}`);
      return send();
    },
  }),
}));

const DEPT_B = { id: "test_department_b", name: "[E2E_TEST]開発部" };
const DEPT_C = { id: "test_department_c", name: "[E2E_TEST]総務部" };
const DEPT_D = { id: "test_department_d", name: "[E2E_TEST]経理部" };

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
  request: { readonly signal: AbortSignal },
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

type JoinedPage = { items: ChannelItem[]; nextCursor: string | null };
type Joined =
  | ChannelItem[]
  | ((
      url: URL,
    ) => ChannelItem[] | JoinedPage | Promise<ChannelItem[] | JoinedPage>);

function respondSidebar(joined: Joined, others: Others) {
  const calls: URL[] = [];
  server.use(
    http.get("/api/channels", async ({ request }) => {
      const url = new URL(request.url);
      if (url.searchParams.get("section") === null) {
        const result =
          typeof joined === "function" ? await joined(url) : joined;
        const joinedPage = Array.isArray(result)
          ? { items: result, nextCursor: null }
          : result;
        return HttpResponse.json({
          items: joinedPage.items.map(({ ...item }) => {
            delete (item as Partial<OtherItem>).departmentIsActive;
            return item;
          }),
          nextCursor: joinedPage.nextCursor,
        });
      }
      calls.push(url);
      const result = await others(
        url.searchParams.get("cursor"),
        calls.length,
        request,
      );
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
const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  setUnauthenticatedHandler(() => undefined);
  writeLog.length = 0;
});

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

it("#483 AC-2: FE-07 実際のサイドバー（SidebarNav）の並びは自部署 → 参加中 → 他部署 → DM → 案件で、リンクを押すと onNavigate を呼ぶ", async () => {
  respondSidebar([COMPANY], () => page([OF_B]));
  const onNavigate = vi.fn();
  const { user } = renderFolderDisplay(<SidebarNav onNavigate={onNavigate} />);
  const link = await screen.findByRole("link", { name: OF_B.name });
  await screen.findByRole("link", { name: COMPANY.name });
  const headings = [
    `自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`,
    "参加中のチャンネル",
    "他部署",
    "ダイレクトメッセージ",
    "案件",
  ].map((text) => screen.getByText(text, { exact: true, selector: "p" }));
  for (const [index, heading] of headings.slice(1).entries())
    expect(headings[index]?.compareDocumentPosition(heading)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  await user.click(link);
  expect(onNavigate).toHaveBeenCalledTimes(1);
});

it("#483 AC-1: FE-08 取り直しの途中は続きを取らず、取り直しの結果（参加の後の未読・（無効））を出す。取り直しが終われば続きを読める", async () => {
  respondUnread({ counts: { [OF_B.roomId]: 3 } });
  const later = announcement("005", DEPT_C, {
    name: "[E2E_TEST]後のページのお知らせ",
  });
  let first = page([{ ...OF_B, joined: false }], "test_next");
  const gate = deferredFolderResponse();
  let holding = false;
  const calls = respondSidebar([], async (cursor) => {
    if (cursor !== null) return page([later]);
    const result = first;
    if (holding) await gate.promise;
    return result;
  });
  const { client, user } = renderSidebar();
  await screen.findByRole("link", { name: OF_B.name });
  // 参加・部署の無効化の成功の後と同じ取り直し（チャンネルのキー）
  first = page(
    [{ ...OF_B, joined: true, departmentIsActive: false }],
    "test_next",
  );
  holding = true;
  act(() => {
    void client.invalidateQueries({ queryKey: channelKeys.all });
  });
  await waitFor(() => expect(calls).toHaveLength(2));
  await user.click(more());
  gate.release();
  const refreshed = `${OF_B.name}（無効） 未読 3件`;
  await within(section()).findByRole("link", { name: refreshed });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(calls.map((url) => url.searchParams.get("cursor"))).toEqual([
    null,
    null,
  ]);
  await user.click(more());
  await within(section()).findByRole("link", { name: later.name });
  expect(within(section()).getAllByRole("link")).toHaveLength(2);
  expect(within(section()).getByRole("link", { name: refreshed })).toBeTruthy();
});

it("#483 AC-1: FE-09 先頭のページを読んだ後に部署が改名され、同じチャンネルが続きのページにも来ても、新しい名前で1行だけ出す", async () => {
  const renamed = { ...OF_C, name: "[E2E_TEST]総務第二部のお知らせ" };
  respondSidebar([], (cursor) =>
    cursor === null ? page([OF_C, OF_B], "test_next") : page([renamed]),
  );
  const { user } = renderSidebar();
  await screen.findByRole("link", { name: C_LINK });
  await user.click(more());
  const renamedLink = `${renamed.name}（無効）`;
  await within(section()).findByRole("link", { name: renamedLink });
  expect(linkNames(section())).toEqual([OF_B.name, renamedLink]);
});

it("#483 AC-2: FE-04b 異動の後、前の部署のお知らせが他部署の欄のまだ読んでいないページにあっても、参加中に前の部署の行を残さない", async () => {
  const ownA = { ...OF_A, joined: true };
  let department = "a";
  respondFolderLists({
    normal: (url) =>
      folderPage(
        [],
        [
          url.pathname.includes(DEPT_B.id)
            ? folderChannel(2, {
                id: OF_B.id,
                name: OF_B.name,
                purpose: "announcement",
              })
            : folderChannel(1, {
                id: OF_A.id,
                name: OF_A.name,
                purpose: "announcement",
              }),
        ],
        { canManage: false },
      ),
    manage: () => folderPage(),
  });
  // 異動では、サーバーが前の部署の専用・お知らせから外し、新しい部署のものに参加させる
  respondSidebar(
    () => (department === "a" ? [ownA, COMPANY] : [OF_B, COMPANY]),
    (cursor) => {
      if (department === "a") return page([OF_C]);
      return cursor === null ? page([OF_C], "test_next") : page([OF_A]);
    },
  );
  const { client } = renderSidebar();
  await screen.findByRole("link", { name: COMPANY.name });
  await screen.findByRole("link", { name: C_LINK });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.getAllByRole("link", { name: OF_A.name })).toHaveLength(1);
  expect(linkNames(joinedSection())).toEqual([COMPANY.name]);
  department = "b";
  respondFolderProfile(DEPT_B);
  await act(() => client.refetchQueries({ queryKey: profileKeys.me }));
  await screen.findByRole("link", { name: OF_B.name });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(linkNames(joinedSection())).toEqual([COMPANY.name]);
  expect(linkNames(section())).toEqual([C_LINK]);
  expect(screen.queryByRole("link", { name: OF_A.name })).toBeNull();
  expect(screen.getAllByRole("link", { name: OF_B.name })).toHaveLength(1);
});

const USER2_SESSION = {
  user: FOLDER_ADMIN,
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
};

/** main.tsx と同じ共通の処理（401 の処理・利用者の切り替えの見張り）をつなぎ、未読の応答を止められるようにする */
function connectCommonAuth(client: ReturnType<typeof displayClient>) {
  const navigate = vi.fn();
  setUnauthenticatedHandler(
    createUnauthenticatedHandler({
      queryClient: client,
      navigate,
      currentPath: () => "/",
    }),
  );
  disposers.push(installUserSwitchGuard(client));
  const unread = {
    user: "user1" as "user1" | "user2",
    hold: undefined as Promise<void> | undefined,
    requests: 0,
  };
  server.use(
    http.get("/api/me/unread", async () => {
      unread.requests += 1;
      // 前の利用者の応答は、止めている間に利用者が替わっても前の利用者の件数のまま届く
      const items =
        unread.user === "user1" ? [{ roomId: OF_B.roomId, count: 3 }] : [];
      if (unread.hold !== undefined) await unread.hold;
      return HttpResponse.json({ items, nextCursor: null });
    }),
  );
  return { navigate, unread };
}

const STALE = ["未読 3件", OF_C.name];

it("#483 AC-1: FE-05d 共通の処理で利用者が直接替わったとき、前の利用者の遅い続きのページと未読が届いても、途中のどの描画にも前の一覧と同じ部屋の前の未読を出さない", async () => {
  const listGate = deferredFolderResponse();
  const unreadGate = deferredFolderResponse();
  let user2 = false;
  const calls = respondSidebar([], async (cursor) => {
    if (user2) return page([OF_B]);
    if (cursor === null) return page([OF_B], "test_next");
    await listGate.promise;
    return page([OF_C]);
  });
  const client = displayClient();
  const { unread } = connectCommonAuth(client);
  const watch = createRenderWatch(STALE);
  const { user } = renderFolderDisplay(
    <watch.Watch>
      <ChannelSidebarSections linkClassName={displayLinkClassName} />
    </watch.Watch>,
    client,
  );
  await screen.findByRole("link", { name: `${OF_B.name} 未読 3件` });
  await user.click(more());
  await waitFor(() => expect(calls).toHaveLength(2));
  unread.hold = unreadGate.promise;
  const before = unread.requests;
  act(() => {
    void client.refetchQueries({ queryKey: unreadKeys.all });
  });
  await waitFor(() => expect(unread.requests).toBe(before + 1));
  watch.arm();
  user2 = true;
  unread.user = "user2";
  respondFolderSession([], FOLDER_ADMIN);
  respondFolderProfile(DEPT_D, FOLDER_ADMIN);
  await act(() => client.refetchQueries({ queryKey: authKeys.session }));
  await screen.findByRole("link", { name: OF_B.name });
  listGate.release();
  unreadGate.release();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(unread.requests).toBeGreaterThan(before + 1);
  expect(linkNames(section())).toEqual([OF_B.name]);
  expect(watch.commits()).toBeGreaterThan(0);
  expect(watch.hits).toEqual([]);
});

it("#483 AC-1: FE-05e この欄の取得が 401 になり別の利用者が入ったとき、前の利用者の遅い未読が届いても、途中のどの描画にも前の一覧と同じ部屋の前の未読を出さない", async () => {
  const unreadGate = deferredFolderResponse();
  let state: "user1" | "lost" | "user2" = "user1";
  respondSidebar([], () => {
    if (state === "lost") return failure(401, "UNAUTHENTICATED");
    return state === "user1" ? page([OF_B, OF_C]) : page([OF_B]);
  });
  const client = displayClient();
  const { navigate, unread } = connectCommonAuth(client);
  const watch = createRenderWatch(STALE);
  renderFolderDisplay(
    <watch.Watch>
      <ChannelSidebarSections linkClassName={displayLinkClassName} />
    </watch.Watch>,
    client,
  );
  await screen.findByRole("link", { name: `${OF_B.name} 未読 3件` });
  expect(screen.getByRole("link", { name: C_LINK })).toBeTruthy();
  unread.hold = unreadGate.promise;
  const before = unread.requests;
  act(() => {
    void client.refetchQueries({ queryKey: unreadKeys.all });
  });
  await waitFor(() => expect(unread.requests).toBe(before + 1));
  state = "lost";
  // 失効の後は、セッションの取得も 401 になる
  server.use(
    http.get("/api/auth/session", () => failure(401, "UNAUTHENTICATED")),
  );
  await act(() =>
    client.refetchQueries({
      queryKey: channelKeys.otherAnnouncements(
        FOLDER_OWNER.id,
        FOLDER_DEPARTMENT.id,
      ),
    }),
  );
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/login"));
  await waitFor(() => expect(heading()).toBeNull());
  watch.arm();
  state = "user2";
  unread.user = "user2";
  respondFolderSession([], FOLDER_ADMIN);
  respondFolderProfile(DEPT_D, FOLDER_ADMIN);
  await act(() => publishSession(client, USER2_SESSION));
  await screen.findByRole("link", { name: OF_B.name });
  unreadGate.release();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(unread.requests).toBeGreaterThan(before + 1);
  expect(linkNames(section())).toEqual([OF_B.name]);
  expect(watch.commits()).toBeGreaterThan(0);
  expect(watch.hits).toEqual([]);
});

it("#483 AC-2: FE-04c 参加中の一覧は joined=true で要求し、参加していない公開チャンネルを参加中に出さない", async () => {
  const unjoined = channelItem("006", {
    name: "[E2E_TEST]未参加の公開",
    joined: false,
  });
  const joinedCalls: URL[] = [];
  // サーバーと同じく、joined の指定で返す行を変える（指定なし：全部、false：未参加だけ）
  respondSidebar(
    (url) => {
      joinedCalls.push(url);
      const joined = url.searchParams.get("joined");
      if (joined === "true") return [COMPANY];
      return joined === "false" ? [unjoined] : [COMPANY, unjoined];
    },
    () => page([]),
  );
  const { client } = renderSidebar();
  await screen.findByRole("link", { name: COMPANY.name });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(linkNames(joinedSection())).toEqual([COMPANY.name]);
  expect(screen.queryByRole("link", { name: unjoined.name })).toBeNull();
  expect(joinedCalls.length).toBeGreaterThan(0);
  expect(joinedCalls.map((url) => url.searchParams.get("joined"))).toEqual(
    joinedCalls.map(() => "true"),
  );
});

it("#483 AC-2: FE-04d 参加中の一覧は、最初の表示・表示し直し・同じ所属の取り直し・所属が分からなくなったときには余計に取り直さず、異動（A→B）でちょうど1回取り直す。ほかの要求は増やさない", async () => {
  let department = "a";
  const joinedCalls: URL[] = [];
  respondSidebar(
    (url) => {
      joinedCalls.push(url);
      return department === "a"
        ? [{ ...OF_A, joined: true }, COMPANY]
        : [COMPANY];
    },
    () => page([]),
  );
  // 件数を数える要求。未読は 403 にして定期の取得を止め、回数を時間に左右されないようにする
  const counts = { session: 0, unread: 0 };
  server.use(
    http.get("/api/auth/session", () => {
      counts.session += 1;
      return HttpResponse.json(folderSession());
    }),
    http.get("/api/me/unread", () => {
      counts.unread += 1;
      return failure(403, "FORBIDDEN");
    }),
  );
  const client = displayClient();
  const settle = () => waitFor(() => expect(client.isFetching()).toBe(0));
  const first = renderSidebar(client);
  await screen.findByRole("link", { name: COMPANY.name });
  await settle();
  // 最初の表示：1回だけ
  expect(joinedCalls).toHaveLength(1);
  // 表示し直し（キャッシュに本人と所属がある状態で描き直す）：表示のときの取得の1回だけ
  first.unmount();
  renderSidebar(client);
  await screen.findByRole("link", { name: COMPANY.name });
  await settle();
  expect(joinedCalls).toHaveLength(2);
  // 同じ所属の取り直しでは取り直さない
  await act(() => client.refetchQueries({ queryKey: profileKeys.me }));
  await settle();
  expect(joinedCalls).toHaveLength(2);
  // 異動（A→B）：参加中の一覧はちょうど1回。セッション・未読の要求は増やさない
  const before = { ...counts };
  department = "b";
  respondFolderProfile(DEPT_B);
  await act(() => client.refetchQueries({ queryKey: profileKeys.me }));
  await waitFor(() => expect(joinedCalls).toHaveLength(3));
  await settle();
  expect(joinedCalls).toHaveLength(3);
  expect(counts).toEqual(before);
  expect(linkNames(joinedSection())).toEqual([COMPANY.name]);
  // 所属が分からなくなったとき（所属なし）には取り直さない
  respondFolderProfile(null);
  await act(() => client.refetchQueries({ queryKey: profileKeys.me }));
  // 所属なしが描画に反映されたこと（欄が消える）を待ち、その描画の後の処理まで流してから数える
  await waitFor(() => expect(heading()).toBeNull());
  await act(async () => {});
  await settle();
  expect(joinedCalls).toHaveLength(3);
});

it("#483 AC-2: FE-04e 本人と所属が分かった状態で表示し直しても、この欄は参加中の一覧を自分から取り直さない（キャッシュが新しい間は要求しない）", async () => {
  const joinedCalls: URL[] = [];
  respondSidebar(
    (url) => {
      joinedCalls.push(url);
      return [COMPANY];
    },
    () => page([]),
  );
  // 取り直しの時期を TanStack Query の既定（古くなったら表示のときに取り直す）から切り離し、
  // 欄の側が取り直しを起こすかだけを見る
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: Infinity,
      },
    },
  });
  const first = renderSidebar(client);
  await screen.findByRole("link", { name: COMPANY.name });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(joinedCalls).toHaveLength(1);
  first.unmount();
  renderSidebar(client);
  await screen.findByRole("link", { name: COMPANY.name });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(joinedCalls).toHaveLength(1);
});

const LATER = announcement("005", DEPT_C, {
  name: "[E2E_TEST]後のページのお知らせ",
});
const REFRESHED = `${OF_B.name}（無効） 未読 3件`;

/** 先頭のページは、取り直しを始める時点の内容を返す。holding の間は、gate を開けるまで返さない */
function respondHeldFirstPage(next: () => Page | Response) {
  const state = {
    first: page([{ ...OF_B, joined: false }], "test_next"),
    holding: false,
    gate: deferredFolderResponse(),
  };
  const calls = respondSidebar([], async (cursor) => {
    if (cursor !== null) return next();
    const result = state.first;
    if (state.holding) await state.gate.promise;
    return result;
  });
  return { state, calls };
}

/** 取り直しの結果の行、続きの行の順に出ている（未読のバッジの数字が表示の文字に入るため、読み上げ名で確かめる） */
function expectRefreshedThenLater() {
  const links = within(section()).getAllByRole("link");
  expect(links).toHaveLength(2);
  expect(links[0]).toBe(
    within(section()).getByRole("link", { name: REFRESHED }),
  );
  expect(links[1]).toBe(
    within(section()).getByRole("link", { name: LATER.name }),
  );
}

/** 参加・部署の無効化の成功の後と同じ取り直しを始め、ボタンが止まる描画を待たずに押す */
function refetchAndClickBeforeRender(client: QueryClient, button: HTMLElement) {
  let enabledAtClick = false;
  act(() => {
    void client.invalidateQueries({ queryKey: channelKeys.all });
    enabledAtClick = !(button as HTMLButtonElement).disabled;
    fireEvent.click(button);
  });
  return enabledAtClick;
}

it("#483 AC-1: FE-08b 取り直しを始めた直後、ボタンが止まる描画より前に「さらに表示」を押しても、取り直しを取り消さず、その結果を出す", async () => {
  respondUnread({ counts: { [OF_B.roomId]: 3 } });
  const { state, calls } = respondHeldFirstPage(() => page([LATER]));
  const { client, user } = renderSidebar();
  await screen.findByRole("link", { name: OF_B.name });
  state.first = page(
    [{ ...OF_B, joined: true, departmentIsActive: false }],
    "test_next",
  );
  state.holding = true;
  expect(refetchAndClickBeforeRender(client, more())).toBe(true);
  await waitFor(() => expect(calls).toHaveLength(2));
  state.gate.release();
  await within(section()).findByRole("link", { name: REFRESHED });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(calls.map((url) => url.searchParams.get("cursor"))).toEqual([
    null,
    null,
  ]);
  // 取り直しが終われば、続きは読める
  await user.click(more());
  await within(section()).findByRole("link", { name: LATER.name });
  expectRefreshedThenLater();
});

it("#483 AC-1: FE-08c 続きの失敗の後、取り直しを始めた直後に描画より前に「もう一度読み込む」を押しても、取り直しを取り消さず、その結果を出す", async () => {
  respondUnread({ counts: { [OF_B.roomId]: 3 } });
  let nextFails = true;
  const { state, calls } = respondHeldFirstPage(() =>
    nextFails ? failure(500) : page([LATER]),
  );
  const { client, user } = renderSidebar();
  await screen.findByRole("link", { name: OF_B.name });
  await user.click(more());
  await within(section()).findByRole("button", { name: "もう一度読み込む" });
  state.first = page(
    [{ ...OF_B, joined: true, departmentIsActive: false }],
    "test_next",
  );
  state.holding = true;
  expect(refetchAndClickBeforeRender(client, reload())).toBe(true);
  await waitFor(() => expect(calls).toHaveLength(3));
  state.gate.release();
  await within(section()).findByRole("link", { name: REFRESHED });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(calls.map((url) => url.searchParams.get("cursor"))).toEqual([
    null,
    "test_next",
    null,
  ]);
  nextFails = false;
  await user.click(more());
  await within(section()).findByRole("link", { name: LATER.name });
  expectRefreshedThenLater();
});

function JoinProbe() {
  const join = useJoinChannel();
  return (
    <>
      <button type="button" onClick={() => join.mutate(OF_B.id)}>
        [E2E_TEST]操作する
      </button>
      <output data-testid="operation-status">{join.status}</output>
    </>
  );
}

function DeactivateProbe() {
  const { deactivate } = useDepartmentMutations();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          deactivate.mutate({
            id: DEPT_C.id,
            version: 1,
            signal: new AbortController().signal,
          })
        }
      >
        [E2E_TEST]操作する
      </button>
      <output data-testid="operation-status">{deactivate.status}</output>
    </>
  );
}

/**
 * 他部署の欄の最初の取得（操作の前の内容）を止めたまま、操作を成功させる。
 * 操作の後の取り直しが始まり、操作の後の内容が出て、最初の要求が実際に中断されたことを確かめてから、止めていた応答を届ける。
 * その後も、操作の後の内容だけが、1か所に出ていることを確かめる。
 * 中断を無視して最後に届く遅い成功の応答への耐性は確かめない（中断を期待する経路だけを確かめる）
 */
async function expectOperationWinsFirstFetch({
  Probe,
  before,
  after,
  expected,
  channelId,
  gone = [],
}: {
  Probe: ComponentType;
  before: OtherItem[];
  after: () => OtherItem[];
  expected: string;
  channelId: string;
  gone?: string[];
}) {
  const gate = deferredFolderResponse();
  const first: { signal?: AbortSignal } = {};
  let done = false;
  const calls = respondSidebar(
    () => (done ? after().filter((item) => item.joined) : []),
    async (_cursor, call, request) => {
      const result = page(done ? after() : before);
      if (call !== 1) return result;
      first.signal = request.signal;
      await gate.promise;
      return result;
    },
  );
  const client = displayClient();
  const { user } = renderFolderDisplay(
    <>
      <ChannelSidebarSections linkClassName={displayLinkClassName} />
      <Probe />
    </>,
    client,
  );
  try {
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(within(section()).getByText("読み込み中です")).toBeTruthy();
    done = true;
    await user.click(
      screen.getByRole("button", { name: "[E2E_TEST]操作する" }),
    );
    // 操作の後の取り直しが始まり、操作の後の内容が出て操作が終わってから、操作の前の応答を届ける
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
    await within(section()).findByRole("link", { name: expected });
    await waitFor(() =>
      expect(screen.getByTestId("operation-status").textContent).toBe(
        "success",
      ),
    );
    // 操作の前の最初の要求は、止めた応答を届ける前に、実際に中断されている
    expect(first.signal?.aborted).toBe(true);
  } finally {
    // 途中で失敗しても、止めた応答を残さない
    gate.release();
  }
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(
    within(section()).getAllByRole("link", { name: expected }),
  ).toHaveLength(1);
  expect(
    screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href") === `/channels/${channelId}`),
  ).toHaveLength(1);
  for (const name of gone)
    expect(screen.queryByRole("link", { name })).toBeNull();
  return { client, calls };
}

it.each([
  {
    label: "参加",
    Probe: JoinProbe,
    before: [{ ...OF_B, joined: false }],
    after: [{ ...OF_B, joined: true }],
    counts: { [OF_B.roomId]: 5 },
    expected: `${OF_B.name} 未読 5件`,
    channelId: OF_B.id,
    respond: () =>
      server.use(
        http.post(`/api/channels/${OF_B.id}/join`, () =>
          HttpResponse.json({
            channelId: OF_B.id,
            roomId: OF_B.roomId,
            joinedAt: "2026-12-17T00:00:00.000Z",
          }),
        ),
      ),
  },
  {
    label: "部署の無効化",
    Probe: DeactivateProbe,
    before: [{ ...OF_C, departmentIsActive: true }],
    after: [OF_C],
    counts: { [OF_B.roomId]: 5 },
    expected: C_LINK,
    channelId: OF_C.id,
    respond: () =>
      server.use(
        http.post(`/api/admin/departments/${DEPT_C.id}/deactivate`, () =>
          HttpResponse.json({
            id: DEPT_C.id,
            isActive: false,
            version: 2,
            updatedAt: "2026-12-17T00:00:00.000Z",
          }),
        ),
      ),
  },
])(
  "#483 AC-1: FE-10 最初の取得の途中に$labelが成功し、操作の後の取り直しの内容（未読・（無効））が出た後に操作の前の応答が届いても、操作の前の内容に戻さない",
  async ({ Probe, before, after, counts, expected, channelId, respond }) => {
    respondUnread({ counts });
    respond();
    await expectOperationWinsFirstFetch({
      Probe,
      before,
      after: () => after,
      expected,
      channelId,
    });
  },
);

// 部署の操作の試験の部署 ID は、実物と同じ ULID の形（26文字）にする
const ulid = (tag: string) => `01JTE483${tag}`.padEnd(26, "0");
const OPS_DEPT = { id: ulid("DPTD"), name: "[E2E_TEST]調達部" };
const OF_OPS = announcement("008", OPS_DEPT);
const RENAMED_NAME = "[E2E_TEST]調達第二部";
const NEW_DEPT = { id: ulid("DPTE"), name: "[E2E_TEST]新設部" };
const NEW_ANN = announcement("009", NEW_DEPT);
const UPDATED_AT = "2026-12-17T00:00:00.000Z";

/** 部署の作成・改名・オーナー交代ができる全体管理者（本人）。再認証は済んだばかり */
function respondAdminSession() {
  server.use(
    http.get("/api/auth/session", () =>
      HttpResponse.json({
        ...folderSession([
          FOLDER_PERMISSION,
          "perm.client.manage",
          "perm.workspace.create",
          "perm.workspace.manage",
        ]),
        reauthenticatedAt: new Date().toISOString(),
      }),
    ),
  );
}

type DepartmentWorld = {
  /** 他部署の欄の、サーバーの今の内容 */
  others: OtherItem[];
  /** 届いた書き込みの要求 */
  sent: { method: string; path: string; body: Record<string, unknown> }[];
};

/**
 * 部署の書き込みの模擬（形は department-harness と同じ。作成は 201）。
 * 送られた名前・指名先から、他部署の欄の内容を変える。オーナーになった人だけが、その部署の専用・お知らせに参加する（#206 AC-1・AC-2、C-164）
 */
function respondDepartmentWrites(world: DepartmentWorld) {
  const receive = async (
    request: { readonly method: string; json(): Promise<unknown> },
    path: string,
  ) => {
    const body = (await request.json()) as Record<string, unknown>;
    world.sent.push({ method: request.method, path, body });
    writeLog.push(`${request.method} ${path}`);
    return body;
  };
  server.use(
    http.post("/api/departments", async ({ request }) => {
      const body = await receive(request, "/api/departments");
      const name = String(body.name);
      const ownerUserId = String(body.ownerUserId);
      world.others = [
        ...world.others,
        announcement(
          "009",
          { id: NEW_DEPT.id, name },
          { joined: ownerUserId === FOLDER_OWNER.id },
        ),
      ];
      return HttpResponse.json(
        {
          id: NEW_DEPT.id,
          name,
          description: String(body.description),
          ownerUserId,
          dedicatedChannelId: ulid("RMDE"),
          announcementChannelId: NEW_ANN.id,
          version: 1,
          createdAt: UPDATED_AT,
        },
        { status: 201 },
      );
    }),
    http.patch("/api/admin/departments/:id", async ({ request, params }) => {
      const id = String(params.id);
      const body = await receive(request, `/api/admin/departments/${id}`);
      const name = String(body.name);
      world.others = world.others.map((item) =>
        item.departmentId === id
          ? { ...item, name: `${name}のお知らせ`, departmentName: name }
          : item,
      );
      return HttpResponse.json({
        id,
        name,
        version: Number(body.version) + 1,
        updatedAt: UPDATED_AT,
      });
    }),
    http.put("/api/departments/:id/owner", async ({ request, params }) => {
      const id = String(params.id);
      const body = await receive(request, `/api/departments/${id}/owner`);
      const ownerUserId = String(body.ownerUserId);
      world.others = world.others.map((item) =>
        item.departmentId === id && ownerUserId === FOLDER_OWNER.id
          ? { ...item, joined: true }
          : item,
      );
      return HttpResponse.json({
        departmentId: id,
        ownerUserId,
        version: Number(body.version) + 1,
        updatedAt: UPDATED_AT,
      });
    }),
  );
}

type DepartmentOperation = "create" | "createSelf" | "rename" | "changeOwner";

function DepartmentProbe({ operation }: { operation: DepartmentOperation }) {
  const mutations = useDepartmentMutations();
  const start = {
    create: () =>
      mutations.create.mutate({
        name: NEW_DEPT.name,
        description: "",
        ownerUserId: FOLDER_ADMIN.id,
      }),
    createSelf: () =>
      mutations.create.mutate({
        name: NEW_DEPT.name,
        description: "",
        ownerUserId: FOLDER_OWNER.id,
      }),
    rename: () =>
      mutations.rename.mutate({
        id: OPS_DEPT.id,
        version: 1,
        name: RENAMED_NAME,
      }),
    // 画面（OwnerChangeDialog）と同じく、選んだ人の所属と全体管理者かどうかを添えて送る
    changeOwner: () =>
      mutations.changeOwner.mutate({
        department: { id: OPS_DEPT.id, version: 1 },
        assignment: { ownerUserId: FOLDER_OWNER.id },
        expected: {
          ownerDepartmentId: FOLDER_DEPARTMENT.id,
          ownerIsGlobalAdmin: true,
        },
      }),
  }[operation];
  const status =
    mutations[operation === "createSelf" ? "create" : operation].status;
  return (
    <>
      <button type="button" onClick={start}>
        [E2E_TEST]操作する
      </button>
      <output data-testid="operation-status">{status}</output>
    </>
  );
}

it.each([
  {
    label: "部署の作成（別の人をオーナーに指名）",
    operation: "create" as const,
    before: [OF_B],
    expected: NEW_ANN.name,
    channelId: NEW_ANN.id,
    gone: [],
    reauth: "部署の作成",
    sent: {
      method: "POST",
      path: "/api/departments",
      body: {
        name: NEW_DEPT.name,
        description: "",
        ownerUserId: FOLDER_ADMIN.id,
      },
    },
    joined: false,
  },
  {
    label: "部署の作成（自分をオーナーに指名）",
    operation: "createSelf" as const,
    before: [OF_B],
    expected: NEW_ANN.name,
    channelId: NEW_ANN.id,
    gone: [],
    reauth: "部署の作成",
    sent: {
      method: "POST",
      path: "/api/departments",
      body: {
        name: NEW_DEPT.name,
        description: "",
        ownerUserId: FOLDER_OWNER.id,
      },
    },
    joined: true,
  },
  {
    label: "部署の改名",
    operation: "rename" as const,
    before: [OF_B, OF_OPS],
    expected: `${RENAMED_NAME}のお知らせ`,
    channelId: OF_OPS.id,
    gone: [OF_OPS.name],
    reauth: "部署名の変更",
    sent: {
      method: "PATCH",
      path: `/api/admin/departments/${OPS_DEPT.id}`,
      body: { name: RENAMED_NAME, version: 1 },
    },
    joined: false,
  },
  {
    label: "オーナー交代（自分を指名）",
    operation: "changeOwner" as const,
    before: [OF_B, OF_OPS],
    expected: OF_OPS.name,
    channelId: OF_OPS.id,
    gone: [],
    reauth: "オーナーの変更",
    sent: {
      method: "PUT",
      path: `/api/departments/${OPS_DEPT.id}/owner`,
      body: {
        ownerUserId: FOLDER_OWNER.id,
        version: 1,
        expectedOwnerDepartmentId: FOLDER_DEPARTMENT.id,
        expectedOwnerIsGlobalAdmin: true,
      },
    },
    joined: true,
  },
])(
  "#483 AC-1: FE-10 最初の取得の途中に全体管理者の$labelが成功し、送った名前・指名先どおりの行が出た後に操作の前の応答が届いても戻さない。未読の件数は、操作の後の未読の取得で、参加したものにだけ出す",
  async ({
    operation,
    before,
    expected,
    channelId,
    gone,
    reauth,
    sent,
    joined,
  }) => {
    respondAdminSession();
    const unread = respondUnread({ counts: {} });
    const world: DepartmentWorld = { others: [...before], sent: [] };
    respondDepartmentWrites(world);
    const { client } = await expectOperationWinsFirstFetch({
      Probe: () => <DepartmentProbe operation={operation} />,
      before,
      after: () => world.others,
      expected,
      channelId,
      gone,
    });
    // 再認証を挟んで1回だけ送り、送った内容で応答した
    expect(writeLog).toEqual([
      `再認証:${reauth}`,
      `${sent.method} ${sent.path}`,
    ]);
    expect(world.sent).toEqual([sent]);
    expect(world.others.find((item) => item.id === channelId)?.joined).toBe(
      joined,
    );
    // 操作の後に、そのお知らせと、参加済みの対照の行（OF_B）の未読が、同じ応答で届く。
    // 次の未読の取得（ポーリングの代わりに取り直す）で受け取り、対照の件数が出たことで、応答が画面に反映されたことを確かめる
    expect(before[0]).toEqual(OF_B);
    expect(OF_B.joined).toBe(true);
    unread.counts.set(channelId, 3);
    unread.counts.set(OF_B.roomId, 2);
    const requested = unread.listRequests.length;
    await act(() => client.refetchQueries({ queryKey: unreadKeys.counts }));
    expect(unread.listRequests.length).toBeGreaterThan(requested);
    await within(section()).findByRole("link", {
      name: `${OF_B.name} 未読 2件`,
    });
    if (joined) {
      await within(section()).findByRole("link", {
        name: `${expected} 未読 3件`,
      });
    } else {
      // 参加していないお知らせは、未読の件数が返っても出さない
      expect(
        within(section()).getByRole("link", { name: expected }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("link", { name: `${expected} 未読 3件` }),
      ).toBeNull();
    }
    for (const name of gone)
      expect(screen.queryByRole("link", { name })).toBeNull();
  },
);

const JOINED_MORE = channelItem("006", {
  name: "[E2E_TEST]参加中の続き",
  joined: true,
});

/** 異動（A→B）の前後の、他部署の欄と自部署の欄の応答。A のお知らせは、異動の後は他部署の欄の2ページ目にある */
function respondTransferLists() {
  respondFolderLists({
    normal: (url) =>
      folderPage(
        [],
        [
          url.pathname.includes(DEPT_B.id)
            ? folderChannel(2, {
                id: OF_B.id,
                name: OF_B.name,
                purpose: "announcement",
              })
            : folderChannel(1, {
                id: OF_A.id,
                name: OF_A.name,
                purpose: "announcement",
              }),
        ],
        { canManage: false },
      ),
    manage: () => folderPage(),
  });
}

async function transferToB(client: QueryClient, state: { department: string }) {
  state.department = "b";
  respondFolderProfile(DEPT_B);
  await act(() => client.refetchQueries({ queryKey: profileKeys.me }));
}

it("#483 AC-2: FE-04f 参加中の最初の取得の途中に異動し、前の所属の応答が最後に届いても、参加中に前の部署の行を残さない", async () => {
  const ownA = { ...OF_A, joined: true };
  const state = { department: "a" };
  respondTransferLists();
  const gate = deferredFolderResponse();
  const joinedCalls: string[] = [];
  respondSidebar(
    async () => {
      const department = state.department;
      joinedCalls.push(department);
      if (department === "b") return [OF_B, COMPANY];
      await gate.promise;
      return [ownA, COMPANY];
    },
    (cursor) => {
      if (state.department === "a") return page([OF_C]);
      return cursor === null ? page([OF_C], "test_next") : page([OF_A]);
    },
  );
  const { client } = renderSidebar();
  await screen.findByText(`自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`);
  await screen.findByRole("link", { name: C_LINK });
  expect(joinedCalls).toEqual(["a"]);
  await transferToB(client, state);
  await screen.findByRole("link", { name: OF_B.name });
  await waitFor(() => expect(joinedCalls).toEqual(["a", "b"]));
  // 異動の前に送った参加中の応答が、最後に届く
  gate.release();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await within(joinedSection()).findByRole("link", { name: COMPANY.name });
  expect(linkNames(joinedSection())).toEqual([COMPANY.name]);
  expect(linkNames(section())).toEqual([C_LINK]);
  expect(screen.queryByRole("link", { name: OF_A.name })).toBeNull();
});

it("#483 AC-2: FE-04g 異動の後の参加中の取り直しの途中に、参加中の「さらに表示」を押しても、取り直しを取り消さず、前の部署の行を残さない", async () => {
  const ownA = { ...OF_A, joined: true };
  const state = { department: "a" };
  respondTransferLists();
  const gate = deferredFolderResponse();
  const joinedCalls: (string | null)[] = [];
  respondSidebar(
    async (url) => {
      const cursor = url.searchParams.get("cursor");
      const department = state.department;
      joinedCalls.push(cursor === null ? department : cursor);
      if (cursor !== null) return [JOINED_MORE];
      if (department === "a")
        return { items: [ownA, COMPANY], nextCursor: "test_joined_next" };
      await gate.promise;
      return { items: [OF_B, COMPANY], nextCursor: "test_joined_next" };
    },
    (cursor) => {
      if (state.department === "a") return page([OF_C]);
      return cursor === null ? page([OF_C], "test_next") : page([OF_A]);
    },
  );
  const { client, user } = renderSidebar();
  await within(joinedSection()).findByRole("link", { name: COMPANY.name });
  await screen.findByRole("link", { name: C_LINK });
  const joinedMore = () =>
    within(joinedSection()).getByRole("button", { name: "さらに表示" });
  await transferToB(client, state);
  await waitFor(() => expect(joinedCalls).toEqual(["a", "b"]));
  await user.click(joinedMore());
  gate.release();
  await screen.findByRole("link", { name: OF_B.name });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(joinedCalls).toEqual(["a", "b"]);
  expect(linkNames(joinedSection())).toEqual([COMPANY.name]);
  expect(screen.queryByRole("link", { name: OF_A.name })).toBeNull();
  // 取り直しが終われば、続きは読める
  await user.click(joinedMore());
  await within(joinedSection()).findByRole("link", { name: JOINED_MORE.name });
  expect(linkNames(joinedSection())).toEqual([COMPANY.name, JOINED_MORE.name]);
  expect(screen.queryByRole("link", { name: OF_A.name })).toBeNull();
});

it("#483 AC-1: FE-11 参加の成功の後に取り消すのは本人の他部署の欄の最初の取得だけで、取得中のほかのクエリ（異動を反映するプロフィールの取り直し）は取り消さない", async () => {
  respondUnread({ counts: {} });
  respondSidebar([], () => page([{ ...OF_B, joined: false }]));
  server.use(
    http.post(`/api/channels/${OF_B.id}/join`, () =>
      HttpResponse.json({
        channelId: OF_B.id,
        roomId: OF_B.roomId,
        joinedAt: UPDATED_AT,
      }),
    ),
  );
  const client = displayClient();
  const { user } = renderFolderDisplay(
    <>
      <ChannelSidebarSections linkClassName={displayLinkClassName} />
      <JoinProbe />
    </>,
    client,
  );
  await screen.findByRole("link", { name: OF_B.name });
  await screen.findByText(`自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`);
  // 参加ではプロフィールを取り直さない。異動の反映（プロフィールの取り直し）を止めたまま、参加を成功させる
  const profileGate = deferredFolderResponse();
  respondFolderProfile(DEPT_B);
  server.use(
    // 何も返さないと、止めた後に次のハンドラー（B の応答）へ進む
    http.get("/api/me/profile", async () => {
      await profileGate.promise;
    }),
  );
  act(() => {
    void client.refetchQueries({ queryKey: profileKeys.me });
  });
  await waitFor(() =>
    expect(client.isFetching({ queryKey: profileKeys.me })).toBe(1),
  );
  await user.click(screen.getByRole("button", { name: "[E2E_TEST]操作する" }));
  await waitFor(() =>
    expect(screen.getByTestId("operation-status").textContent).toBe("success"),
  );
  profileGate.release();
  await screen.findByText(`自部署のチャンネル（${DEPT_B.name}）`);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(client.getQueryState(profileKeys.me)?.status).toBe("success");
});

it("#483 AC-1: FE-11b 取り消すのは本人の他部署の欄の、まだデータの無い取得だけ（別人・無関係・データのある取り直しは取り消さず、本人が分からなければ何も取り消さない）", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const gate = deferredFolderResponse();
  const aborted: string[] = [];
  const fetchHeld = (label: string, queryKey: readonly unknown[]) =>
    client
      .fetchQuery({
        queryKey,
        queryFn: ({ signal }) => {
          signal.addEventListener("abort", () => aborted.push(label));
          return gate.promise.then(() => label);
        },
      })
      .then(
        () => `${label}:完了`,
        () => `${label}:取り消し`,
      );
  // 本人の、データのある他部署の欄（前の所属）。取り直しの途中にする
  client.setQueryData(
    channelKeys.otherAnnouncements(FOLDER_OWNER.id, DEPT_B.id),
    page([OF_B]),
  );
  const results = Promise.all([
    fetchHeld(
      "本人の初回",
      channelKeys.otherAnnouncements(FOLDER_OWNER.id, FOLDER_DEPARTMENT.id),
    ),
    fetchHeld(
      "本人の別の所属の初回",
      channelKeys.otherAnnouncements(FOLDER_OWNER.id, DEPT_C.id),
    ),
    fetchHeld(
      "別人の初回",
      channelKeys.otherAnnouncements(FOLDER_ADMIN.id, FOLDER_DEPARTMENT.id),
    ),
    fetchHeld("チャンネルの一覧の初回", channelKeys.list({ joined: true })),
    fetchHeld("プロフィールの初回", profileKeys.me),
    fetchHeld("未読の初回", unreadKeys.counts),
    fetchHeld(
      "本人の取り直し",
      channelKeys.otherAnnouncements(FOLDER_OWNER.id, DEPT_B.id),
    ),
  ]);
  try {
    expect(client.isFetching()).toBe(7);
    // 本人が分からないときは、何も取り消さない
    await cancelFirstOtherAnnouncements(client, undefined);
    expect(aborted).toEqual([]);
    await cancelFirstOtherAnnouncements(client, FOLDER_OWNER.id);
    expect([...aborted].sort()).toEqual(["本人の初回", "本人の別の所属の初回"]);
  } finally {
    gate.release();
  }
  expect(await results).toEqual([
    "本人の初回:取り消し",
    "本人の別の所属の初回:取り消し",
    "別人の初回:完了",
    "チャンネルの一覧の初回:完了",
    "プロフィールの初回:完了",
    "未読の初回:完了",
    "本人の取り直し:完了",
  ]);
  expect(client.isFetching()).toBe(0);
});
