// #506 AC-1・AC-2（F-1〜F-4。C-240 の 5、C-220）：S-32（共通フォルダ）の資格喪失を、App を通して確かめる。
// 画面全体の喪失（権限 ID が無い）はホームへ、範囲の喪失（管理できる範囲が替わった）は同じ画面で切り替え、
// 資格も範囲も残る拒否は今のまま（文を出して入力を保つ）。データは架空。
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "./features/auth";
import { setUnauthenticatedHandler } from "./services/api-client";
import {
  findHome,
  installDomStubs,
  renderApp,
  type DomStubs,
} from "./test/app-shell-harness";
import {
  FOLDER_ADMIN,
  FOLDER_DEPARTMENT,
  FOLDER_OWNER,
  FOLDER_PERMISSION,
  OTHER_FOLDER_DEPARTMENT,
  channelFolder,
  deferredFolderResponse,
  folderFailure,
  folderName,
  folderPage,
  folderSession,
  respondFolderDepartments,
  respondFolderLists,
  respondFolderProfile,
  respondFolderWrites,
} from "./test/channel-folder-handlers";
import { server } from "./test/server";

const LOST = "共通フォルダを管理する権限がなくなったため、ホームに移りました。";
const RANGE_LOST =
  "この範囲のフォルダを管理できなくなったため、表示を切り替えました";
const OTHER_NAME = "[UNIT_TEST_506]他部署のフォルダ";

let stubs: DomStubs;
const unauthenticated = vi.fn();
beforeEach(() => {
  stubs = installDomStubs();
  stubs.setDesktop(true);
  setUnauthenticatedHandler(unauthenticated);
});
afterEach(() => {
  stubs.restore();
  setUnauthenticatedHandler(() => undefined);
  unauthenticated.mockReset();
});

/** セッションの応答を、テストの途中で差し替えられるようにする */
function world(
  initial: { permissions?: string[]; user?: typeof FOLDER_OWNER } = {},
) {
  const user = initial.user ?? FOLDER_OWNER;
  const state = {
    permissions: initial.permissions ?? [FOLDER_PERMISSION],
    sessions: 0,
  };
  server.use(
    http.get("/api/auth/session", () => {
      state.sessions += 1;
      return HttpResponse.json(folderSession(state.permissions, user));
    }),
  );
  return state;
}

const region = (name: string) =>
  screen.findByRole("region", { name: `フォルダ「${name}」` });

async function openRename(user: ReturnType<typeof renderApp>["user"]) {
  await region(folderName(1));
  await user.click(
    screen.getByRole("button", {
      name: `フォルダ「${folderName(1)}」の名前を変更`,
    }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: `フォルダ「${folderName(1)}」の名前を変更`,
  });
  const input = within(dialog).getByRole("textbox", { name: "フォルダ名" });
  await user.clear(input);
  await user.type(input, "[[UNIT_TEST_506]]入力中の名前");
  return { dialog, input: input as HTMLInputElement };
}

const manageQueries = (client: ReturnType<typeof renderApp>["client"]) =>
  client.getQueryCache().findAll({
    predicate: ({ queryKey }) =>
      queryKey[0] === "channel-folders" && queryKey[3] === "manage",
  });
const normalQueries = (client: ReturnType<typeof renderApp>["client"]) =>
  client.getQueryCache().findAll({
    predicate: ({ queryKey }) =>
      queryKey[0] === "channel-folders" && queryKey[3] === "normal",
  });

async function expectHomeWithNotice(
  client: ReturnType<typeof renderApp>["client"],
) {
  const main = await findHome();
  expect((await within(main).findByText(LOST)).textContent).toContain(LOST);
  expect(screen.getByTestId("path").textContent).toBe("/");
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(manageQueries(client)).toHaveLength(0));
}

describe("#506 AC-1 S-32 の画面全体の喪失", () => {
  it("#506 AC-1・AC-2: 管理の一覧の取り直しが403で権限IDが無ければ、名前と入力を消してホームへ移り、左のメニューの通常の一覧は残す", async () => {
    respondFolderProfile();
    const session = world();
    respondFolderLists({
      normal: () => folderPage([], [], { canManage: false }),
      manage: (_url, call) =>
        call === 1
          ? folderPage([channelFolder(1)])
          : folderFailure(403, "この操作を行う権限がありません"),
    });
    const { user, client } = renderApp("/channel-folders");
    await openRename(user);
    session.permissions = [];
    await act(() =>
      client.refetchQueries({
        predicate: ({ queryKey }) => queryKey[3] === "manage",
      }),
    );
    await expectHomeWithNotice(client);
    expect(screen.queryByText(folderName(1))).toBeNull();
    expect(screen.queryByDisplayValue(/入力中の名前/)).toBeNull();
    expect(normalQueries(client).length).toBeGreaterThan(0);
  });

  it("#506 AC-1: 名前を入力中にセッションから権限が消えたら、ホームへ移り、何も送らない", async () => {
    respondFolderProfile();
    const session = world();
    respondFolderLists(() => folderPage([channelFolder(1)]));
    const writes = respondFolderWrites(() => new HttpResponse(null));
    const { user, client } = renderApp("/channel-folders");
    await openRename(user);
    session.permissions = [];
    await act(() => client.refetchQueries({ queryKey: authKeys.session }));
    await expectHomeWithNotice(client);
    expect(writes).toHaveLength(0);
  });

  it("#506 AC-1: 改名が403で権限IDが無ければ、ホームへ移る（書き込みは1回）", async () => {
    respondFolderProfile();
    const session = world();
    respondFolderLists(() => folderPage([channelFolder(1)]));
    const writes = respondFolderWrites(() => {
      session.permissions = [];
      return folderFailure(403, "この操作を行う権限がありません");
    });
    const { user, client } = renderApp("/channel-folders");
    const { dialog } = await openRename(user);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await expectHomeWithNotice(client);
    expect(writes).toHaveLength(1);
    expect(screen.queryByText("保存しました")).toBeNull();
  });
});

describe("#506 AC-3 S-32 の資格も範囲も残る拒否（C-220）", () => {
  it("#506 AC-3: 改名が403でも資格と範囲が残れば、ダイアログに文を出して入力を保ち、確かめは1回", async () => {
    respondFolderProfile();
    const session = world();
    respondFolderLists(() => folderPage([channelFolder(1)]));
    const writes = respondFolderWrites(() =>
      folderFailure(403, "この操作を行う権限がありません"),
    );
    const { user } = renderApp("/channel-folders");
    const { dialog, input } = await openRename(user);
    const sessionsBefore = session.sessions;
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "この操作を行う権限がありません",
    );
    expect(input.value).toContain("入力中の名前");
    expect(writes).toHaveLength(1);
    expect(session.sessions).toBe(sessionsBefore + 1);
    expect(screen.getByTestId("path").textContent).toBe("/channel-folders");
    expect(screen.queryByText(RANGE_LOST)).toBeNull();
  });
});

describe("#506 AC-1 S-32 の範囲の喪失", () => {
  it("#506 AC-1・AC-2: 権限IDが残ったまま開いている範囲だけ管理できなくなったら、同じ画面で見られる範囲に切り替える", async () => {
    let department: typeof FOLDER_DEPARTMENT = FOLDER_DEPARTMENT;
    server.use(
      http.get("/api/me/profile", () =>
        HttpResponse.json({
          ...FOLDER_ADMIN,
          legalName: "testuser_506_profile",
          avatarVersion: null,
          email: "testuser_506@example.com",
          extension: null,
          jobTitle: null,
          department,
          status: { kind: "available", returnAt: null, message: null },
        }),
      ),
    );
    const session = world({
      user: FOLDER_ADMIN,
      permissions: [FOLDER_PERMISSION, "perm.workspace.create"],
    });
    respondFolderDepartments();
    respondFolderLists({
      normal: () => folderPage([], [], { canManage: false }),
      manage: (url) =>
        url.pathname.includes(OTHER_FOLDER_DEPARTMENT.id)
          ? folderPage([channelFolder(2, { name: OTHER_NAME })])
          : folderPage([channelFolder(1)]),
    });
    respondFolderWrites(() => {
      session.permissions = [FOLDER_PERMISSION];
      department = OTHER_FOLDER_DEPARTMENT;
      return folderFailure(403, "この操作を行う権限がありません");
    });
    const { user, client } = renderApp(
      `/channel-folders?scope=${FOLDER_DEPARTMENT.id}`,
    );
    const { dialog } = await openRename(user);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await screen.findByText(RANGE_LOST)).toBeTruthy();
    await region(OTHER_NAME);
    expect(screen.queryByText(folderName(1))).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("保存しました")).toBeNull();
    expect(screen.getByRole("heading", { name: "共通フォルダ" })).toBeTruthy();
    await waitFor(() =>
      expect(
        manageQueries(client).filter(
          ({ queryKey }) => queryKey[2] === FOLDER_DEPARTMENT.id,
        ),
      ).toHaveLength(0),
    );
    expect(screen.queryByText(LOST)).toBeNull();
  });
});

describe("#506 AC-2 S-32 の遅れた応答と書き込みの片付け", () => {
  it.each([200, 401])(
    "#506 AC-2: 喪失で取得の通信を中止し、遅れて届いた%sの応答を画面・キャッシュ・ログインの移動に使わない",
    async (status) => {
      respondFolderProfile();
      const session = world();
      const gate = deferredFolderResponse();
      let held: AbortSignal | undefined;
      let manageCalls = 0;
      server.use(
        http.get(
          "/api/departments/:departmentId/channel-folders",
          async ({ request }) => {
            const view = new URL(request.url).searchParams.get("view");
            if (view !== "manage")
              return HttpResponse.json(
                folderPage([], [], { canManage: false }),
              );
            manageCalls += 1;
            if (manageCalls === 1)
              return HttpResponse.json(folderPage([channelFolder(1)]));
            held = request.signal;
            await gate.promise;
            return status === 200
              ? HttpResponse.json(folderPage([channelFolder(9)]))
              : HttpResponse.json(
                  { code: "UNAUTHENTICATED", message: "ログインしてください" },
                  { status: 401 },
                );
          },
        ),
      );
      const { client } = renderApp("/channel-folders");
      await region(folderName(1));
      act(() => {
        void client.refetchQueries({
          predicate: ({ queryKey }) => queryKey[3] === "manage",
        });
      });
      await waitFor(() => expect(manageCalls).toBe(2));
      session.permissions = [];
      await act(() => client.refetchQueries({ queryKey: authKeys.session }));
      await expectHomeWithNotice(client);
      expect(held?.aborted).toBe(true);
      await act(async () => {
        gate.release();
        await Promise.resolve();
      });
      expect(screen.queryByText(folderName(9))).toBeNull();
      expect(manageQueries(client)).toHaveLength(0);
      expect(unauthenticated).not.toHaveBeenCalled();
    },
  );

  it("#506 AC-2: 送信中に喪失した改名は、終わった後も「保存しました」を出さず、MutationCacheに名前を残さない", async () => {
    respondFolderProfile();
    const session = world();
    respondFolderLists(() => folderPage([channelFolder(1)]));
    const gate = deferredFolderResponse();
    const writes = respondFolderWrites(async () => {
      await gate.promise;
      return HttpResponse.json(channelFolder(1, { version: 4 }));
    });
    const { user, client } = renderApp("/channel-folders");
    const { dialog } = await openRename(user);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    session.permissions = [];
    await act(() => client.refetchQueries({ queryKey: authKeys.session }));
    await expectHomeWithNotice(client);
    await act(async () => {
      gate.release();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(client.getMutationCache().getAll()).toHaveLength(0),
    );
    expect(screen.queryByText("保存しました")).toBeNull();
  });
});
