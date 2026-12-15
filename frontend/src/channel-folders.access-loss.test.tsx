// #506 AC-1・AC-2（F-1〜F-4。C-240 の 5、C-220）：S-32（共通フォルダ）の資格喪失を、App を通して確かめる。
// 画面全体の喪失（権限 ID が無い）はホームへ、範囲の喪失（管理できる範囲が替わった）は同じ画面で切り替え、
// 資格も範囲も残る拒否は今のまま（文を出して入力を保つ）。データは架空。
import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "./features/auth";
import { departmentKeys } from "./features/departments/query-keys";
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

/** 所属の部署を途中で替えられ、確かめの取得を保留・差し替えできるプロフィール */
function profileWorld(user: typeof FOLDER_OWNER = FOLDER_OWNER) {
  const state = {
    department: FOLDER_DEPARTMENT as typeof FOLDER_DEPARTMENT,
    next: undefined as
      | ((request: { signal: AbortSignal }) => Response | Promise<Response>)
      | undefined,
  };
  const body = () => ({
    ...user,
    legalName: "testuser_506_profile",
    avatarVersion: null,
    email: "testuser_506@example.com",
    extension: null,
    jobTitle: null,
    department: state.department,
    status: { kind: "available", returnAt: null, message: null },
  });
  server.use(
    http.get("/api/me/profile", ({ request }) =>
      state.next ? state.next(request) : HttpResponse.json(body()),
    ),
  );
  return { state, body };
}

const byDepartment = (url: URL) =>
  url.pathname.includes(OTHER_FOLDER_DEPARTMENT.id)
    ? folderPage([channelFolder(2, { name: OTHER_NAME })])
    : url.pathname.includes(FOLDER_DEPARTMENT.id)
      ? folderPage([channelFolder(1)])
      : folderPage([channelFolder(3)]);
const lists = () =>
  respondFolderLists({
    normal: () => folderPage([], [], { canManage: false }),
    manage: byDepartment,
  });
const manageScopes = (client: ReturnType<typeof renderApp>["client"]) =>
  manageQueries(client).map(({ queryKey }) => queryKey[2]);
const refetchProfile = (client: ReturnType<typeof renderApp>["client"]) =>
  act(() => client.refetchQueries({ queryKey: ["profile", "me"] }));

describe("#506 AC-1 S-32 の範囲の喪失（403 を使わずに確定した場合）", () => {
  it("#506 AC-1・AC-2: オーナーの自部署が替わったら、古い範囲の一覧・入力・書き込みを捨てて知らせる", async () => {
    const profile = profileWorld();
    world();
    lists();
    const gate = deferredFolderResponse();
    const writes = respondFolderWrites(async () => {
      await gate.promise;
      return HttpResponse.json(channelFolder(1, { version: 4 }));
    });
    const { user, client } = renderApp("/channel-folders");
    const { dialog } = await openRename(user);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    profile.state.department = OTHER_FOLDER_DEPARTMENT;
    await refetchProfile(client);
    expect(await screen.findByText(RANGE_LOST)).toBeTruthy();
    await region(OTHER_NAME);
    expect(screen.queryByText(folderName(1))).toBeNull();
    expect(screen.queryByDisplayValue(/入力中の名前/)).toBeNull();
    expect(manageScopes(client)).toEqual([OTHER_FOLDER_DEPARTMENT.id]);
    await act(async () => {
      gate.release();
    });
    await waitFor(() =>
      expect(client.getMutationCache().getAll()).toHaveLength(0),
    );
    expect(screen.queryByText("保存しました")).toBeNull();
  });

  it.each(["403", "セッションの更新"])(
    "#506 AC-1: 全体管理者が資格を失い所属が別の部署なら、会社直属と前の部署の一覧を残さない（%s）",
    async (trigger) => {
      const profile = profileWorld(FOLDER_ADMIN);
      const session = world({
        user: FOLDER_ADMIN,
        permissions: [FOLDER_PERMISSION, "perm.workspace.create"],
      });
      respondFolderDepartments();
      lists();
      const demote = () => {
        session.permissions = [FOLDER_PERMISSION];
        profile.state.department = OTHER_FOLDER_DEPARTMENT;
      };
      respondFolderWrites(() => {
        demote();
        return folderFailure(403, "この操作を行う権限がありません");
      });
      const { user, client } = renderApp("/channel-folders?scope=company");
      await region(folderName(3));
      await user.selectOptions(
        screen.getByLabelText("管理対象"),
        FOLDER_DEPARTMENT.id,
      );
      const { dialog } = await openRename(user);
      expect(manageScopes(client)).toHaveLength(2);
      if (trigger === "403")
        await user.click(within(dialog).getByRole("button", { name: "保存" }));
      else {
        demote();
        await act(() => client.refetchQueries({ queryKey: authKeys.session }));
      }
      expect(await screen.findByText(RANGE_LOST)).toBeTruthy();
      await region(OTHER_NAME);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(folderName(1))).toBeNull();
      await waitFor(() =>
        expect(manageScopes(client)).toEqual([OTHER_FOLDER_DEPARTMENT.id]),
      );
    },
  );

  it("#506 AC-3: 全体管理者が自分で範囲を切り替えても、片付けも知らせもしない", async () => {
    profileWorld(FOLDER_ADMIN);
    world({
      user: FOLDER_ADMIN,
      permissions: [FOLDER_PERMISSION, "perm.workspace.create"],
    });
    respondFolderDepartments();
    lists();
    const { user, client } = renderApp("/channel-folders?scope=company");
    await region(folderName(3));
    await user.selectOptions(
      screen.getByLabelText("管理対象"),
      FOLDER_DEPARTMENT.id,
    );
    await region(folderName(1));
    expect(manageScopes(client)).toHaveLength(2);
    expect(screen.queryByText(RANGE_LOST)).toBeNull();
  });
});

describe("#506 AC-2 S-32 の並べ替えの前の追加の取得", () => {
  it.each(["画面全体", "範囲"])(
    "#506 AC-2: 次のページを待つ間に%sを失ったら、並べ替えを送らず、変数も残さない",
    async (loss) => {
      const profile = profileWorld();
      const session = world();
      const gate = deferredFolderResponse();
      let nextRequested = 0;
      respondFolderLists({
        normal: () => folderPage([], [], { canManage: false }),
        manage: async (url) => {
          if (url.pathname.includes(OTHER_FOLDER_DEPARTMENT.id))
            return folderPage([channelFolder(2, { name: OTHER_NAME })]);
          if (!url.searchParams.has("cursor"))
            return folderPage([channelFolder(1)], [], {
              nextCursor: "[UNIT_TEST_506]next",
            });
          nextRequested += 1;
          await gate.promise;
          return folderPage([channelFolder(3)]);
        },
      });
      const writes = respondFolderWrites(() =>
        HttpResponse.json({ items: [] }),
      );
      const { user, client } = renderApp("/channel-folders");
      await region(folderName(1));
      await user.click(
        screen.getByRole("button", {
          name: `フォルダ「${folderName(1)}」を下へ`,
        }),
      );
      await waitFor(() => expect(nextRequested).toBe(1));
      if (loss === "画面全体") {
        session.permissions = [];
        await act(() => client.refetchQueries({ queryKey: authKeys.session }));
        await expectHomeWithNotice(client);
      } else {
        profile.state.department = OTHER_FOLDER_DEPARTMENT;
        await refetchProfile(client);
        await region(OTHER_NAME);
      }
      await act(async () => {
        gate.release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(writes).toHaveLength(0);
      expect(client.getMutationCache().getAll()).toHaveLength(0);
    },
  );
});

describe("#506 AC-2 S-32 の範囲の確かめの中断", () => {
  it.each([200, 401])(
    "#506 AC-2: 確かめの取得を待つ間に画面全体を失ったら中止し、遅れた%sの応答を使わない",
    async (status) => {
      const profile = profileWorld();
      const session = world();
      lists();
      const gate = deferredFolderResponse();
      let held: AbortSignal | undefined;
      respondFolderWrites(() => {
        profile.state.next = async (request) => {
          held = request.signal;
          await gate.promise;
          return status === 200
            ? HttpResponse.json({
                ...profile.body(),
                department: OTHER_FOLDER_DEPARTMENT,
              })
            : HttpResponse.json(
                { code: "UNAUTHENTICATED", message: "ログインしてください" },
                { status: 401 },
              );
        };
        return folderFailure(403, "この操作を行う権限がありません");
      });
      const { user, client } = renderApp("/channel-folders");
      const { dialog } = await openRename(user);
      await user.click(within(dialog).getByRole("button", { name: "保存" }));
      await waitFor(() => expect(held).toBeDefined());
      session.permissions = [];
      await act(() => client.refetchQueries({ queryKey: authKeys.session }));
      await expectHomeWithNotice(client);
      expect(held?.aborted).toBe(true);
      await act(async () => {
        gate.release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(unauthenticated).not.toHaveBeenCalled();
      expect(screen.queryByText(RANGE_LOST)).toBeNull();
      expect(screen.getByTestId("path").textContent).toBe("/");
      expect(
        client.getQueryData<{ department: { id: string } }>(["profile", "me"])
          ?.department.id,
      ).toBe(FOLDER_DEPARTMENT.id);
    },
  );

  it("#506 AC-3: 確かめの取得が形の合わない200なら、元の403の文を出し、一覧を取り直し、失敗を記録する", async () => {
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const profile = profileWorld();
    world();
    const reads = lists();
    respondFolderWrites(() => {
      profile.state.next = () => HttpResponse.json({ unexpected: true });
      return folderFailure(403, "この操作を行う権限がありません");
    });
    const { user } = renderApp("/channel-folders");
    const { dialog, input } = await openRename(user);
    const before = reads.length;
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "この操作を行う権限がありません",
    );
    await waitFor(() => expect(reads.length).toBeGreaterThan(before));
    expect(report).toHaveBeenCalledTimes(1);
    expect(input.value).toContain("入力中の名前");
    report.mockRestore();
  });
});

describe("#506 AC-2 通常のプロフィールが一時的な失敗の間の範囲の喪失", () => {
  /** 通常のプロフィールの取り直しを失敗させてから、所属を別の部署に替える */
  async function failThenMove(
    profile: ReturnType<typeof profileWorld>,
    client: ReturnType<typeof renderApp>["client"],
  ) {
    profile.state.next = () =>
      folderFailure(500, "[UNIT_TEST_506]一時的な失敗");
    await refetchProfile(client);
    profile.state.next = undefined;
    profile.state.department = OTHER_FOLDER_DEPARTMENT;
  }

  /** 改名の入力中に、通常のプロフィールは失敗したまま、専用の確かめで所属の変更が分かる */
  async function loseByCheck(trigger: string) {
    const profile = profileWorld();
    const session = world();
    let denied = false;
    respondFolderLists({
      normal: () => folderPage([], [], { canManage: false }),
      manage: (url) =>
        denied && url.pathname.includes(FOLDER_DEPARTMENT.id)
          ? folderFailure(403, "この操作を行う権限がありません")
          : byDepartment(url),
    });
    const writes = respondFolderWrites(() =>
      trigger === "書き込み"
        ? folderFailure(403, "この操作を行う権限がありません")
        : HttpResponse.json(channelFolder(1, { version: 4 })),
    );
    const view = renderApp("/channel-folders");
    const { dialog } = await openRename(view.user);
    await failThenMove(profile, view.client);
    denied = true;
    if (trigger === "書き込み")
      await view.user.click(
        within(dialog).getByRole("button", { name: "保存" }),
      );
    else
      await act(() =>
        view.client.refetchQueries({
          predicate: ({ queryKey }) => queryKey[3] === "manage",
        }),
      );
    expect(await screen.findByText(RANGE_LOST)).toBeTruthy();
    return { ...view, profile, session, writes };
  }

  it.each(["書き込み", "一覧"])(
    "#506 AC-2: %sの403から喪失を確定したら、ダイアログ・フォルダ名・入力を消して新しい範囲へ切り替える",
    async (trigger) => {
      const { client, writes } = await loseByCheck(trigger);
      await region(OTHER_NAME);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(folderName(1))).toBeNull();
      expect(screen.queryByDisplayValue(/入力中の名前/)).toBeNull();
      expect(writes).toHaveLength(trigger === "書き込み" ? 1 : 0);
      // 失敗中の通常のプロフィールは、成功に書き換えない
      expect(client.getQueryState(["profile", "me"])?.status).toBe("error");
    },
  );

  it("#506 AC-2: 所属の部署が無くなったと分かれば、古い部署の画面とダイアログを残さない", async () => {
    const profile = profileWorld();
    world();
    respondFolderLists({
      normal: () => folderPage([], [], { canManage: false }),
      manage: byDepartment,
    });
    respondFolderWrites(() =>
      folderFailure(403, "この操作を行う権限がありません"),
    );
    const { user, client } = renderApp("/channel-folders");
    const { dialog } = await openRename(user);
    await failThenMove(profile, client);
    profile.state.next = () =>
      HttpResponse.json({ ...profile.body(), department: null });
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText("この画面を使う権限がありません"),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(folderName(1))).toBeNull();
  });

  it("#506 AC-2: その後に通常のプロフィールが取れたら、そちらの所属に従う", async () => {
    const { client, profile } = await loseByCheck("一覧");
    await region(OTHER_NAME);
    profile.state.department = FOLDER_DEPARTMENT;
    respondFolderLists({
      normal: () => folderPage([], [], { canManage: false }),
      manage: byDepartment,
    });
    await refetchProfile(client);
    await region(folderName(1));
    expect(screen.queryByText(OTHER_NAME)).toBeNull();
  });

  it("#506 AC-2: 確かめと同じ時刻に通常のプロフィールが成功しても、後の所属に切り替えて前の範囲を残さない", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const { user, client, profile } = await loseByCheck("一覧");
    await region(OTHER_NAME);
    await user.click(
      screen.getByRole("button", {
        name: `フォルダ「${OTHER_NAME}」の名前を変更`,
      }),
    );
    profile.state.department = FOLDER_DEPARTMENT;
    respondFolderLists({
      normal: () => folderPage([], [], { canManage: false }),
      manage: byDepartment,
    });
    await refetchProfile(client);
    await region(folderName(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(OTHER_NAME)).toBeNull();
    expect(manageScopes(client)).toEqual([FOLDER_DEPARTMENT.id]);
    clock.mockRestore();
  });

  it("#506 AC-2: 通常の取得が失敗のまま離れて開き直しても、失った部署を管理対象に戻さない", async () => {
    const { user, profile } = await loseByCheck("一覧");
    await region(OTHER_NAME);
    profile.state.next = () =>
      folderFailure(500, "[UNIT_TEST_506]一時的な失敗");
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]);
    await findHome();
    await user.click(screen.getAllByRole("link", { name: "共通フォルダ" })[0]);
    await region(OTHER_NAME);
    expect(
      screen.queryByRole("option", { name: FOLDER_DEPARTMENT.name }),
    ).toBeNull();
    expect(screen.queryByText(folderName(1))).toBeNull();
  });

  /** 専用の確かめの結果を持つキャッシュ */
  const checkedQueries = (client: ReturnType<typeof renderApp>["client"]) =>
    client.getQueryCache().findAll({ queryKey: ["channel-folder-range"] });
  const checkedText = (client: ReturnType<typeof renderApp>["client"]) =>
    JSON.stringify(checkedQueries(client).map(({ state }) => state.data));
  const leaveScreen = async (user: ReturnType<typeof renderApp>["user"]) => {
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]);
    await findHome();
  };

  it("#506 AC-2: 確かめの結果を持つキャッシュには、所属だけを入れ、氏名・メールを入れない", async () => {
    const { client, profile } = await loseByCheck("一覧");
    await region(OTHER_NAME);
    expect(checkedText(client)).toContain(OTHER_FOLDER_DEPARTMENT.id);
    const { legalName, email, displayName, loginId } = profile.body();
    for (const personal of [legalName, email, displayName, loginId])
      expect(checkedText(client)).not.toContain(personal);
  });

  it.each(["開いたまま", "画面を離れた後"])(
    "#506 AC-2: %sで通常のプロフィールが取れたら、確かめの結果をキャッシュに残さない",
    async (when) => {
      const { user, client } = await loseByCheck("一覧");
      await region(OTHER_NAME);
      if (when === "画面を離れた後") await leaveScreen(user);
      expect(checkedText(client)).toContain(OTHER_FOLDER_DEPARTMENT.id);
      await refetchProfile(client);
      await waitFor(() =>
        expect(checkedText(client)).not.toContain(OTHER_FOLDER_DEPARTMENT.id),
      );
    },
  );

  it.each(["開いたまま", "画面を離れた後"])(
    "#506 AC-2: %sで共通フォルダの資格を失ったら、確かめの結果をキャッシュに残さない",
    async (when) => {
      const { user, client, session, profile } = await loseByCheck("一覧");
      await region(OTHER_NAME);
      if (when === "画面を離れた後") await leaveScreen(user);
      profile.state.next = () =>
        folderFailure(500, "[UNIT_TEST_506]一時的な失敗");
      expect(checkedText(client)).toContain(OTHER_FOLDER_DEPARTMENT.id);
      session.permissions = [];
      await act(() => client.refetchQueries({ queryKey: authKeys.session }));
      if (when === "開いたまま") {
        await expectHomeWithNotice(client);
        await waitFor(() => expect(checkedQueries(client)).toHaveLength(0));
      } else
        await waitFor(() =>
          expect(checkedText(client)).not.toContain(OTHER_FOLDER_DEPARTMENT.id),
        );
    },
  );

  it("#506 AC-3: 資格が残るままのセッションの取り直しでは、確かめの結果を捨てない", async () => {
    const { client } = await loseByCheck("一覧");
    await region(OTHER_NAME);
    await act(() => client.refetchQueries({ queryKey: authKeys.session }));
    expect(checkedText(client)).toContain(OTHER_FOLDER_DEPARTMENT.id);
    expect(screen.queryByText(folderName(1))).toBeNull();
  });

  it("#506 AC-3: その後に全体管理者になったら、失った範囲も選んで保存できる", async () => {
    const { user, client, session, writes } = await loseByCheck("一覧");
    await region(OTHER_NAME);
    respondFolderDepartments();
    respondFolderLists({
      normal: () => folderPage([], [], { canManage: false }),
      manage: byDepartment,
    });
    session.permissions = [FOLDER_PERMISSION, "perm.workspace.create"];
    await act(() => client.refetchQueries({ queryKey: authKeys.session }));
    // オーナーの表示から、全体管理者の表示に入れ替わるのを待つ
    await screen.findByRole("option", { name: "会社直属" });
    await user.selectOptions(
      screen.getByLabelText("管理対象"),
      FOLDER_DEPARTMENT.id,
    );
    const { dialog } = await openRename(user);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(writes).toHaveLength(1));
  });
});

describe("#418 2-7 AC-1（#506 で補強） S-32 資格も範囲も残る一覧の403", () => {
  const MESSAGE = "[UNIT_TEST_506]この操作を行う権限がありません";

  it.each([
    ["オーナー", "初回"],
    ["オーナー", "取り直し"],
    ["全体管理者", "初回"],
    ["全体管理者", "取り直し"],
  ])(
    "#418 2-7 AC-1（#506 で補強）: %sの%sが403なら、文と再読み込みを出して留まる",
    async (who, timing) => {
      const admin = who === "全体管理者";
      const account = admin ? FOLDER_ADMIN : FOLDER_OWNER;
      profileWorld(account);
      const session = world({
        user: account,
        permissions: admin
          ? [FOLDER_PERMISSION, "perm.workspace.create"]
          : [FOLDER_PERMISSION],
      });
      respondFolderDepartments();
      let deny = timing === "初回";
      respondFolderLists({
        normal: () => folderPage([], [], { canManage: false }),
        manage: () =>
          deny ? folderFailure(403, MESSAGE) : folderPage([channelFolder(1)]),
      });
      const writes = respondFolderWrites(() =>
        HttpResponse.json(channelFolder(1, { version: 4 })),
      );
      const { user, client } = renderApp(
        `/channel-folders?scope=${FOLDER_DEPARTMENT.id}`,
      );
      let before = 0;
      if (timing === "取り直し") {
        await openRename(user);
        before = session.sessions;
        deny = true;
        await act(() =>
          client.refetchQueries({
            predicate: ({ queryKey }) => queryKey[3] === "manage",
          }),
        );
      }
      expect(await screen.findByText(MESSAGE)).toBeTruthy();
      const reload = screen.getByRole("button", { name: "再読み込み" });
      if (timing === "取り直し")
        await waitFor(() => expect(session.sessions).toBe(before + 1));
      expect(screen.getByTestId("path").textContent).toBe("/channel-folders");
      expect(screen.queryByText(LOST)).toBeNull();
      expect(screen.queryByText(RANGE_LOST)).toBeNull();
      expect(screen.queryByRole("region", { name: /^フォルダ「/ })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "フォルダを作成" }),
      ).toBeNull();
      deny = false;
      await user.click(reload);
      await region(folderName(1));
      if (timing === "取り直し") {
        const input = screen.getByRole<HTMLInputElement>("textbox", {
          name: "フォルダ名",
        });
        expect(input.value).toContain("入力中の名前");
        expect(writes).toHaveLength(0);
        await user.click(screen.getByRole("button", { name: "保存" }));
        await waitFor(() => expect(writes).toHaveLength(1));
      } else expect(writes).toHaveLength(0);
    },
  );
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

describe("#506 AC-2 全体管理者の資格だけを失ったときの全部署の一覧", () => {
  const ADMIN = [FOLDER_PERMISSION, "perm.workspace.create"];
  const departmentsKey = departmentKeys.allForUser(FOLDER_OWNER.id);

  async function openAsAdmin() {
    profileWorld();
    const session = world({ permissions: ADMIN });
    respondFolderDepartments();
    lists();
    const view = renderApp("/channel-folders");
    await region(folderName(3));
    expect(view.client.getQueryData(departmentsKey)).toBeDefined();
    const refetchSession = () =>
      act(() => view.client.refetchQueries({ queryKey: authKeys.session }));
    return { ...view, session, refetchSession };
  }

  it("#506 AC-2: 資格を失ったら一覧を捨て、通常の一覧と今の部署は使える", async () => {
    const { client, session, refetchSession } = await openAsAdmin();
    session.permissions = [FOLDER_PERMISSION];
    await refetchSession();
    await region(folderName(1));
    expect(client.getQueryData(departmentsKey)).toBeUndefined();
    expect(normalQueries(client).length).toBeGreaterThan(0);
  });

  it("#506 AC-2: 別の画面へ移った後に資格を失っても、一覧を残さない", async () => {
    const { user, client, session, refetchSession } = await openAsAdmin();
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]);
    await findHome();
    session.permissions = [FOLDER_PERMISSION];
    await refetchSession();
    await waitFor(() =>
      expect(client.getQueryData(departmentsKey)).toBeUndefined(),
    );
  });

  it("#506 AC-2: 取得中の一覧は中止し、遅れた応答を入れない", async () => {
    const { client, session, refetchSession } = await openAsAdmin();
    const held = deferredFolderResponse();
    let requests = 0;
    server.use(
      http.get("/api/admin/departments", async () => {
        requests += 1;
        await held.promise;
        return HttpResponse.json({
          items: [FOLDER_DEPARTMENT],
          nextCursor: null,
        });
      }),
    );
    act(() => {
      void client.invalidateQueries({ queryKey: departmentsKey });
    });
    await waitFor(() => expect(requests).toBe(1));
    session.permissions = [FOLDER_PERMISSION];
    await refetchSession();
    await act(async () => {
      held.release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(client.getQueryData(departmentsKey)).toBeUndefined();
  });

  it("#506 AC-3: 全体管理者のままのセッションの取り直しでは、一覧を捨てない", async () => {
    const { client, refetchSession } = await openAsAdmin();
    await refetchSession();
    expect(client.getQueryData(departmentsKey)).toBeDefined();
  });
});

describe("#506 AC-2 S-32 の通信の復帰を待つ書き込み", () => {
  afterEach(() => onlineManager.setOnline(true));

  it.each([
    ["画面全体", "改名"],
    ["画面全体", "作成"],
    ["範囲", "改名"],
    ["範囲", "作成"],
  ])(
    "#506 AC-2: %sを失ったら、復帰後も%sを送らず、変数も残さない",
    async (loss, operation) => {
      const profile = profileWorld();
      world();
      lists();
      const writes = respondFolderWrites(() =>
        HttpResponse.json(channelFolder(1, { version: 4 })),
      );
      const { user, client } = renderApp("/channel-folders");
      await region(folderName(1));
      if (operation === "改名") await openRename(user);
      else {
        await user.click(
          screen.getByRole("button", { name: "フォルダを作成" }),
        );
        await user.type(
          screen.getByRole("textbox", { name: "フォルダ名" }),
          "[[UNIT_TEST_506]入力中の名前",
        );
      }
      onlineManager.setOnline(false);
      await user.click(
        screen.getByRole("button", {
          name: operation === "改名" ? "保存" : "作成",
        }),
      );
      await waitFor(() => expect(client.isMutating()).toBe(1));
      act(() => {
        if (loss === "画面全体")
          client.setQueryData(authKeys.session, (session: object) => ({
            ...session,
            permissions: [],
          }));
        else
          client.setQueryData(["profile", "me"], {
            ...profile.body(),
            department: OTHER_FOLDER_DEPARTMENT,
          });
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      // 復帰を待たずに、未発行の書き込みの変数（名前）を捨てる
      await waitFor(() =>
        expect(client.getMutationCache().getAll()).toHaveLength(0),
      );
      await act(async () => {
        onlineManager.setOnline(true);
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(writes).toHaveLength(0);
      await waitFor(() =>
        expect(client.getMutationCache().getAll()).toHaveLength(0),
      );
    },
  );
});
