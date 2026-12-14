// #506（F-1〜F-4）と S-32 の既存の動き（#418）の境目を確かめる。
// 取得の失敗と再読み込み・範囲の確かめ・操作の失敗の表示・「入れる」のダイアログ。API は MSW の架空の応答だけを使う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChannelFolderAccessGuard, ChannelFolderManager } from ".";
import { installDomStubs, type DomStubs } from "../../test/app-shell-harness";
import {
  FOLDER_ADMIN,
  FOLDER_DEPARTMENT,
  FOLDER_OWNER,
  FOLDER_PERMISSION,
  OTHER_FOLDER_DEPARTMENT,
  channelFolder,
  deferredFolderResponse,
  folderChannel,
  folderChannelId,
  folderFailure,
  folderId,
  folderName,
  folderPage,
  folderSession,
  respondFolderDepartments,
  respondFolderLists,
  respondFolderProfile,
  respondFolderSession,
  respondFolderWrites,
} from "../../test/channel-folder-handlers";
import { server } from "../../test/server";

const DENIED = "この画面を使う権限がありません";
const RANGE_LOST =
  "この範囲のフォルダを管理できなくなったため、表示を切り替えました";
const ADMIN_PERMISSIONS = [FOLDER_PERMISSION, "perm.workspace.create"];
const FAILURE = "[UNIT_TEST_506]失敗の文";

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
  stubs.setDesktop(true);
});
afterEach(() => stubs.restore());

function Location() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="location">
        {location.pathname}
        {location.search}
      </span>
      <button type="button" onClick={() => void navigate(-1)}>
        履歴を戻る
      </button>
    </>
  );
}

function renderScreen({
  entries = ["/channel-folders"],
  guarded = true,
}: { entries?: string[]; guarded?: boolean } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <Routes>
          <Route
            path="/channel-folders"
            element={
              guarded ? (
                <ChannelFolderAccessGuard fallback={<p>権限なし</p>}>
                  <ChannelFolderManager />
                </ChannelFolderAccessGuard>
              ) : (
                <ChannelFolderManager />
              )
            }
          />
          <Route path="/start" element={<p>前の画面</p>} />
        </Routes>
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, user };
}

/** セッションの要求を数え、権限を途中で替えられるようにする */
function sessions(permissions: string[], user = FOLDER_OWNER) {
  const state = { permissions, calls: 0 };
  server.use(
    http.get("/api/auth/session", () => {
      state.calls += 1;
      return HttpResponse.json(folderSession(state.permissions, user));
    }),
  );
  return state;
}

/** プロフィールの要求を数え、所属の部署と失敗を途中で替えられるようにする */
function profiles(user = FOLDER_OWNER) {
  const state: {
    department: { id: string; name: string } | null;
    fail: boolean;
    calls: number;
  } = { department: FOLDER_DEPARTMENT, fail: false, calls: 0 };
  server.use(
    http.get("/api/me/profile", () => {
      state.calls += 1;
      if (state.fail) return folderFailure(500, FAILURE);
      return HttpResponse.json({
        ...user,
        legalName: "testuser_506_profile",
        avatarVersion: null,
        email: "testuser_506@example.com",
        extension: null,
        jobTitle: null,
        department: state.department,
        status: { kind: "available", returnAt: null, message: null },
      });
    }),
  );
  return state;
}

const twoFolders = () =>
  folderPage([
    channelFolder(1, { channels: [folderChannel(1)] }),
    channelFolder(2),
  ]);

const findFolder = (name = folderName(1)) =>
  screen.findByRole("region", { name: `フォルダ「${name}」` });
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });

async function openPut(user: ReturnType<typeof userEvent.setup>) {
  await findFolder();
  await user.click(button("チャンネルをフォルダに入れる"));
  return screen.findByRole("dialog", { name: "チャンネルをフォルダに入れる" });
}

async function submitPut(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
) {
  await user.selectOptions(
    within(dialog).getByLabelText("チャンネル"),
    folderChannelId(1),
  );
  await user.selectOptions(
    within(dialog).getByLabelText("フォルダ"),
    folderId(2),
  );
  await user.click(within(dialog).getByRole("button", { name: "入れる" }));
}

const removeChannelButton = () =>
  screen.getByRole<HTMLButtonElement>("button", {
    name: new RegExp(`チャンネル1.*(外す|出す)`),
  });

describe("#418 2-7 AC-1（#506 で補強） S-32 の入口の状態", () => {
  it("#418 2-7 AC-1（#506 で補強）: セッションの確認中は「確認中です」を出し、一覧を取得しない", async () => {
    const gate = deferredFolderResponse();
    server.use(
      http.get("/api/auth/session", async () => {
        await gate.promise;
        return HttpResponse.json(folderSession());
      }),
    );
    const reads = respondFolderLists();
    renderScreen({ guarded: false });
    expect(screen.getByRole("status").textContent).toBe("確認中です");
    expect(reads).toHaveLength(0);
    gate.release();
  });

  it("#418 2-7 AC-1（#506 で補強）: セッションの取得の失敗は文を出し、再読み込みで取り直す", async () => {
    let fail = true;
    server.use(
      http.get("/api/auth/session", () =>
        fail
          ? folderFailure(500, FAILURE)
          : HttpResponse.json(folderSession([])),
      ),
    );
    const { user } = renderScreen({ guarded: false });
    expect((await screen.findByRole("alert")).textContent).toContain(FAILURE);
    fail = false;
    await user.click(button("再読み込み"));
    expect((await screen.findByRole("alert")).textContent).toBe(DENIED);
  });

  it("#418 2-7 AC-1（#506 で補強）: 管理の権限が無ければ、一覧を取得せず権限なしを出す", async () => {
    respondFolderSession([]);
    const reads = respondFolderLists();
    renderScreen({ guarded: false });
    expect((await screen.findByRole("alert")).textContent).toBe(DENIED);
    expect(reads).toHaveLength(0);
  });

  it("#418 2-7 AC-1（#506 で補強）: 全部署の一覧の取得の失敗は、再読み込みで回復する", async () => {
    respondFolderSession(ADMIN_PERMISSIONS, FOLDER_ADMIN);
    respondFolderProfile(FOLDER_DEPARTMENT, FOLDER_ADMIN);
    respondFolderLists(twoFolders);
    let fail = true;
    server.use(
      http.get("/api/admin/departments", () =>
        fail
          ? folderFailure(500, FAILURE)
          : HttpResponse.json({
              items: [FOLDER_DEPARTMENT],
              nextCursor: null,
            }),
      ),
    );
    const { user } = renderScreen();
    expect((await screen.findByRole("alert")).textContent).toContain(FAILURE);
    fail = false;
    await user.click(button("再読み込み"));
    expect(await findFolder()).toBeTruthy();
  });

  it("#418 2-7 AC-1（#506 で補強）: 自部署の確認の失敗は、再読み込みで回復する", async () => {
    respondFolderSession();
    const profile = profiles();
    profile.fail = true;
    respondFolderLists(twoFolders);
    const { user } = renderScreen();
    expect((await screen.findByRole("alert")).textContent).toContain(FAILURE);
    profile.fail = false;
    await user.click(button("再読み込み"));
    expect(await findFolder()).toBeTruthy();
  });

  it("#418 2-7 AC-1（#506 で補強）: 自部署の取り直しの一時的な失敗は、中身を残して知らせる", async () => {
    respondFolderSession();
    const profile = profiles();
    respondFolderLists(twoFolders);
    const { client } = renderScreen();
    await findFolder();
    expect(screen.queryByRole("status")).toBeNull();
    profile.fail = true;
    await act(() => client.refetchQueries({ queryKey: ["profile", "me"] }));
    expect((await screen.findByRole("status")).textContent).not.toBe("");
    expect(screen.getByRole("region", { name: /フォルダ1/ })).toBeTruthy();
  });

  it("#418 2-7 AC-1（#506 で補強）: 範囲の指定が無いときは履歴を置き換えて足し、戻ると前の画面に戻る", async () => {
    respondFolderSession();
    respondFolderProfile();
    respondFolderLists(twoFolders);
    const { user } = renderScreen({ entries: ["/start", "/channel-folders"] });
    await findFolder();
    expect(screen.getByTestId("location").textContent).toContain(
      `scope=${FOLDER_DEPARTMENT.id}`,
    );
    await user.click(button("履歴を戻る"));
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/start"),
    );
  });
});

describe("#506 AC-1・AC-3 S-32 の範囲の確かめ", () => {
  it("#506 AC-3: 一覧の 500 では、資格も範囲も確かめ直さない", async () => {
    const session = sessions([FOLDER_PERMISSION]);
    const profile = profiles();
    respondFolderLists(() => folderFailure(500, FAILURE));
    renderScreen();
    expect((await screen.findByRole("alert")).textContent).toContain(FAILURE);
    const before = [session.calls, profile.calls];
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect([session.calls, profile.calls]).toEqual(before);
  });

  it("#506 AC-3: 全体管理者の書き込みの 403 は、自部署を確かめず、文を出して留まる", async () => {
    const session = sessions(ADMIN_PERMISSIONS, FOLDER_ADMIN);
    const profile = profiles(FOLDER_ADMIN);
    respondFolderDepartments();
    respondFolderLists(twoFolders);
    respondFolderWrites(() => folderFailure(403, FAILURE));
    const { user } = renderScreen();
    await findFolder();
    const before = [session.calls, profile.calls];
    await user.click(removeChannelButton());
    expect((await screen.findByRole("alert")).textContent).toContain(FAILURE);
    expect(session.calls).toBe(before[0] + 1);
    expect(profile.calls).toBe(before[1]);
    expect(screen.queryByText(RANGE_LOST)).toBeNull();
  });

  it("#506 AC-3: 自部署を確かめる取得が失敗したら、今の表示と文のままにする", async () => {
    sessions([FOLDER_PERMISSION]);
    const profile = profiles();
    respondFolderLists(twoFolders);
    respondFolderWrites(() => {
      profile.fail = true;
      return folderFailure(403, FAILURE);
    });
    const { user } = renderScreen();
    await findFolder();
    await user.click(removeChannelButton());
    expect(await screen.findByText(FAILURE)).toBeTruthy();
    expect(screen.queryByText(RANGE_LOST)).toBeNull();
    expect(screen.getByRole("region", { name: /フォルダ1/ })).toBeTruthy();
  });

  it("#506 AC-1: 所属の部署が無くなったら、範囲を失った知らせと権限なしを出す", async () => {
    sessions([FOLDER_PERMISSION]);
    const profile = profiles();
    respondFolderLists(twoFolders);
    respondFolderWrites(() => {
      profile.department = null;
      return folderFailure(403, FAILURE);
    });
    const { user } = renderScreen();
    await findFolder();
    await user.click(removeChannelButton());
    expect(await screen.findByText(RANGE_LOST)).toBeTruthy();
    expect(await screen.findByText(DENIED)).toBeTruthy();
  });

  it("#506 AC-1: 範囲の知らせは、次に範囲を選んだら消える", async () => {
    const session = sessions(ADMIN_PERMISSIONS, FOLDER_ADMIN);
    const profile = profiles(FOLDER_ADMIN);
    respondFolderDepartments();
    respondFolderLists(twoFolders);
    respondFolderWrites(() => {
      session.permissions = [FOLDER_PERMISSION];
      profile.department = OTHER_FOLDER_DEPARTMENT;
      return folderFailure(403, FAILURE);
    });
    const { user, client } = renderScreen({
      entries: [`/channel-folders?scope=${FOLDER_DEPARTMENT.id}`],
    });
    await findFolder();
    await user.click(removeChannelButton());
    expect(await screen.findByText(RANGE_LOST)).toBeTruthy();
    session.permissions = ADMIN_PERMISSIONS;
    await act(() => client.refetchQueries({ queryKey: ["auth"] }));
    // 全体管理者の選択肢（全部署）に替わってから選ぶ
    await screen.findByRole("option", { name: FOLDER_DEPARTMENT.name });
    await user.selectOptions(
      screen.getByLabelText("管理対象"),
      FOLDER_DEPARTMENT.id,
    );
    await waitFor(() => expect(screen.queryByText(RANGE_LOST)).toBeNull());
  });

  it("#418 2-7 AC-1（#506 で補強）: 範囲を切り替えたら、前の範囲の「保存しました」を持ち越さない", async () => {
    respondFolderSession(ADMIN_PERMISSIONS, FOLDER_ADMIN);
    respondFolderProfile(FOLDER_DEPARTMENT, FOLDER_ADMIN);
    respondFolderDepartments();
    respondFolderLists(twoFolders);
    respondFolderWrites(() => new HttpResponse(null, { status: 204 }));
    const { user } = renderScreen({
      entries: [`/channel-folders?scope=${FOLDER_DEPARTMENT.id}`],
    });
    await findFolder();
    await user.click(removeChannelButton());
    expect(await screen.findByText("保存しました")).toBeTruthy();
    await user.selectOptions(
      screen.getByLabelText("管理対象"),
      OTHER_FOLDER_DEPARTMENT.id,
    );
    await findFolder();
    expect(screen.queryByText("保存しました")).toBeNull();
  });
});

describe("#418 2-7（#506 で補強） S-32 の操作の失敗の表示（資格が残る拒否）", () => {
  function ready() {
    respondFolderSession();
    respondFolderProfile();
  }

  it("#418 2-7 AC-4（#506 で補強）: 外す操作の失敗は文を出し、次の操作を始めると消える", async () => {
    ready();
    respondFolderLists(twoFolders);
    let fail = false;
    respondFolderWrites(() =>
      fail
        ? folderFailure(500, FAILURE)
        : new HttpResponse(null, { status: 204 }),
    );
    const { user } = renderScreen();
    await findFolder();
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(removeChannelButton());
    expect(await screen.findByText("保存しました")).toBeTruthy();
    fail = true;
    await user.click(removeChannelButton());
    expect((await screen.findByRole("alert")).textContent).toContain(FAILURE);
    expect(screen.queryByText("保存しました")).toBeNull();
    await user.click(button("フォルダを作成"));
    await waitFor(() => expect(screen.queryByText(FAILURE)).toBeNull());
  });

  it("#418 2-7 AC-2（#506 で補強）: 並べ替えの失敗は文を出し、やり直すと前の文は消える", async () => {
    ready();
    respondFolderLists(twoFolders);
    const gate = deferredFolderResponse();
    let call = 0;
    const writes = respondFolderWrites(async () => {
      call += 1;
      if (call === 1) return folderFailure(500, FAILURE);
      await gate.promise;
      return HttpResponse.json({ items: [] });
    });
    const { user } = renderScreen();
    await findFolder();
    const down = () => button(`フォルダ「${folderName(1)}」を下へ`);
    await user.click(down());
    expect((await screen.findByRole("alert")).textContent).toContain(FAILURE);
    await user.click(down());
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(screen.queryByText(FAILURE)).toBeNull();
    // 送信中は、ほかの操作を始められない
    expect(button("フォルダを作成").disabled).toBe(true);
    expect(button("チャンネルをフォルダに入れる").disabled).toBe(true);
    gate.release();
    expect(await screen.findByText("保存しました")).toBeTruthy();
    expect(button("フォルダを作成").disabled).toBe(false);
  });

  it("#418 2-7 AC-2（#506 で補強）: 表示の最後のフォルダを下へ動かすときは、先に次のページを取得する", async () => {
    ready();
    const reads = respondFolderLists((url) =>
      url.searchParams.has("cursor")
        ? folderPage([channelFolder(3)])
        : folderPage([channelFolder(1), channelFolder(2)], [], {
            nextCursor: "[UNIT_TEST_506]next",
          }),
    );
    const writes = respondFolderWrites(() => HttpResponse.json({ items: [] }));
    const { user } = renderScreen();
    await findFolder();
    await user.click(button(`フォルダ「${folderName(2)}」を下へ`));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(reads.some((url) => url.searchParams.has("cursor"))).toBe(true);
  });

  it("#418 2-7 AC-2（#506 で補強）: 上へ動かすときは、次のページを先に取得しない", async () => {
    ready();
    const reads = respondFolderLists(() =>
      folderPage([channelFolder(1), channelFolder(2)], [], {
        nextCursor: "[UNIT_TEST_506]next",
      }),
    );
    let readsAtWrite = -1;
    respondFolderWrites(() => {
      readsAtWrite = reads.filter((url) =>
        url.searchParams.has("cursor"),
      ).length;
      return HttpResponse.json({ items: [] });
    });
    const { user } = renderScreen();
    await findFolder();
    await user.click(button(`フォルダ「${folderName(2)}」を上へ`));
    await waitFor(() => expect(readsAtWrite).toBe(0));
  });

  it("#418 2-7 AC-1（#506 で補強）: 一部のページでも管理できないなら、権限なしを出す", async () => {
    ready();
    respondFolderLists((url) =>
      url.searchParams.has("cursor")
        ? folderPage([channelFolder(2)], [], { canManage: false })
        : folderPage([channelFolder(1)], [], {
            nextCursor: "[UNIT_TEST_506]next",
          }),
    );
    const { user } = renderScreen();
    await findFolder();
    await user.click(button("さらに表示"));
    expect((await screen.findByRole("alert")).textContent).toBe(DENIED);
  });

  it("#418 2-7 AC-9（#506 で補強）: 改名の版の競合の後、最新の一覧に無いフォルダは知らせる", async () => {
    ready();
    let gone = false;
    respondFolderLists(() =>
      folderPage(gone ? [channelFolder(2)] : [channelFolder(1)]),
    );
    respondFolderWrites(() =>
      folderFailure(409, "[UNIT_TEST_506]ほかの人が変えました"),
    );
    const { user } = renderScreen();
    await findFolder();
    await user.click(button(`フォルダ「${folderName(1)}」の名前を変更`));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    const reload = await within(dialog).findByRole("button", {
      name: "最新の内容を読み込む",
    });
    gone = true;
    await user.click(reload);
    expect(
      await screen.findByText(/エラーが発生しました|見つかりません/),
    ).toBeTruthy();
  });
});

describe("#418 2-7 AC-4（#506 で補強） S-32 の「入れる」のダイアログ", () => {
  function ready() {
    respondFolderSession();
    respondFolderProfile();
    respondFolderLists(twoFolders);
  }

  it("#418 2-7 AC-4（#506 で補強）: 何も選ばずに送ると、欄ごとに文を出して送らない", async () => {
    ready();
    const writes = respondFolderWrites(() => new HttpResponse(null));
    const { user } = renderScreen();
    const dialog = await openPut(user);
    await user.click(within(dialog).getByRole("button", { name: "入れる" }));
    expect(
      await within(dialog).findByText("チャンネルを選んでください"),
    ).toBeTruthy();
    expect(within(dialog).getByText("フォルダを選んでください")).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(writes).toHaveLength(0);
  });

  it("#418 2-7 AC-4（#506 で補強）: サーバーの入力の誤りは、該当の欄に出す", async () => {
    ready();
    respondFolderWrites(() =>
      folderFailure(422, FAILURE, ["channelId", "folderId"]),
    );
    const { user } = renderScreen();
    const dialog = await openPut(user);
    await submitPut(user, dialog);
    await waitFor(() =>
      expect(within(dialog).getAllByText(FAILURE)).toHaveLength(2),
    );
    for (const label of ["チャンネル", "フォルダ"])
      expect(
        within(dialog).getByLabelText(label).getAttribute("aria-invalid"),
      ).toBe("true");
  });

  it("#418 2-7 AC-4（#506 で補強）: 欄に当たらない入力の誤りは、ダイアログに 1 つだけ出す", async () => {
    ready();
    respondFolderWrites(() => folderFailure(422, FAILURE, ["other"]));
    const { user } = renderScreen();
    const dialog = await openPut(user);
    await submitPut(user, dialog);
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      FAILURE,
    );
    expect(
      within(dialog).getByLabelText("チャンネル").getAttribute("aria-invalid"),
    ).not.toBe("true");
  });

  it("#418 2-7 AC-4（#506 で補強）: 失敗の後に送り直して成功すると、ダイアログを閉じる", async () => {
    ready();
    let fail = true;
    respondFolderWrites(() =>
      fail
        ? folderFailure(500, FAILURE)
        : new HttpResponse(null, { status: 204 }),
    );
    const { user } = renderScreen();
    const dialog = await openPut(user);
    await submitPut(user, dialog);
    await within(dialog).findByRole("alert");
    fail = false;
    await user.click(within(dialog).getByRole("button", { name: "入れる" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("保存しました")).toBeTruthy();
  });

  it.each(["キャンセル", "Esc"])(
    "#418 2-7 AC-4（#506 で補強）: %s で閉じる",
    async (how) => {
      ready();
      const { user } = renderScreen();
      const dialog = await openPut(user);
      if (how === "Esc")
        fireEvent(dialog, new Event("cancel", { cancelable: true }));
      else
        await user.click(
          within(dialog).getByRole("button", { name: "キャンセル" }),
        );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );

  it("#418 2-7 AC-4（#506 で補強）: 送信中は Esc で閉じない", async () => {
    ready();
    const gate = deferredFolderResponse();
    const writes = respondFolderWrites(async () => {
      await gate.promise;
      return new HttpResponse(null, { status: 204 });
    });
    const { user } = renderScreen();
    const dialog = await openPut(user);
    await submitPut(user, dialog);
    await waitFor(() => expect(writes).toHaveLength(1));
    const event = new Event("cancel", { cancelable: true });
    fireEvent(dialog, event);
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole("dialog")).toBeTruthy();
    gate.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
