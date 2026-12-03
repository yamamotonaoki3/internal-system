// #418：S-32 の入口は App を通し、セッション未確定・権限のない直接アクセスも確かめる。
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installDomStubs,
  renderApp,
  type DomStubs,
} from "./test/app-shell-harness";
import {
  FOLDER_ADMIN,
  FOLDER_DEPARTMENT,
  FOLDER_PERMISSION,
  channelFolder,
  deferredFolderResponse,
  folderName,
  folderPage,
  folderSession,
  respondFolderDepartments,
  respondFolderLists,
  respondFolderProfile,
  respondFolderSession,
} from "./test/channel-folder-handlers";
import { server } from "./test/server";

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
  stubs.setDesktop(true);
  respondFolderProfile();
});
afterEach(() => {
  stubs.restore();
});

describe("#418 2-7 AC-1: FE-01 共通フォルダの入口", () => {
  it("#418 2-7 AC-1: FE-01 権限があれば管理メニューの部署から共通フォルダへ移れる", async () => {
    respondFolderSession([FOLDER_PERMISSION, "perm.channel.edit"]);
    const reads = respondFolderLists(() => folderPage([channelFolder(1)]));
    const { user } = renderApp("/");
    const links = await screen.findAllByRole("link", { name: "共通フォルダ" });
    const link = links[0];
    if (link === undefined)
      throw new Error("共通フォルダへのリンクがありません");
    expect(link.getAttribute("href")).toBe("/channel-folders");
    const group = link.closest("details");
    if (group === null) throw new Error("管理メニューのまとまりがありません");
    expect(within(group).getByText("部署")).toBeTruthy();
    expect(
      within(group)
        .getAllByRole("link")
        .map((item) => item.textContent),
    ).toEqual(["チャンネル管理", "共通フォルダ"]);
    await user.click(link);
    expect(
      await screen.findByRole("heading", { level: 1, name: "共通フォルダ" }),
    ).toBeTruthy();
    await screen.findByRole("region", { name: `フォルダ「${folderName(1)}」` });
    expect(screen.getByTestId("path").textContent).toBe("/channel-folders");
    const manageReads = reads.filter(
      (url) => url.searchParams.get("view") === "manage",
    );
    expect(manageReads[0]?.pathname).toBe(
      `/api/departments/${FOLDER_DEPARTMENT.id}/channel-folders`,
    );
    expect(manageReads[0]?.searchParams.get("view")).toBe("manage");
  });

  it.each([
    { permissions: [] },
    { permissions: ["perm.channel.edit"] },
    { permissions: ["perm.workspace.create"] },
  ])(
    "#418 2-7 AC-1: FE-01 フォルダ管理権限がない($permissions)ときは入口を出さない",
    async ({ permissions }) => {
      respondFolderSession(permissions);
      renderApp("/");
      await screen.findByRole("heading", { level: 1, name: "ホーム" });
      expect(screen.queryByRole("link", { name: "共通フォルダ" })).toBeNull();
    },
  );
});

describe("#418 2-7 AC-1: FE-01・FE-05 S-32 のルート", () => {
  it("#418 2-7 AC-1: S-32 確認中にページなしと誤判定せず、利用者IDの確定前は一覧を呼ばない", async () => {
    const gate = deferredFolderResponse();
    server.use(
      http.get("/api/auth/session", async () => {
        await gate.promise;
        return HttpResponse.json(folderSession());
      }),
    );
    const reads = respondFolderLists(() => folderPage([channelFolder(1)]));
    const departments = respondFolderDepartments();
    renderApp("/channel-folders");
    try {
      expect(await screen.findByText("確認中です")).toBeTruthy();
      expect(screen.queryByText("この画面を使う権限がありません")).toBeNull();
      expect(
        screen.queryByRole("heading", { name: "ページが見つかりません" }),
      ).toBeNull();
      expect(reads).toHaveLength(0);
      expect(departments).toHaveLength(0);
    } finally {
      gate.release();
    }
    await screen.findByRole("heading", { level: 1, name: "共通フォルダ" });
    await screen.findByRole("region", { name: `フォルダ「${folderName(1)}」` });
  });

  it.each([
    { permissions: [] },
    { permissions: ["perm.channel.edit"] },
    { permissions: ["perm.workspace.create"] },
  ])(
    "#418 2-7 AC-1: S-32 権限がない($permissions)直接アクセスはページなしを表示し、管理画面もAPIも使わない",
    async ({ permissions }) => {
      respondFolderSession(permissions);
      const reads = respondFolderLists();
      const departments = respondFolderDepartments();
      renderApp("/channel-folders");
      expect(
        await screen.findByRole("heading", { name: "ページが見つかりません" }),
      ).toBeTruthy();
      const main = within(screen.getByRole("main"));
      expect(main.queryByRole("heading", { name: "共通フォルダ" })).toBeNull();
      expect(main.queryByRole("combobox", { name: "管理対象" })).toBeNull();
      expect(main.queryByRole("button", { name: "フォルダを作成" })).toBeNull();
      expect(
        main.queryByRole("button", { name: "チャンネルをフォルダに入れる" }),
      ).toBeNull();
      expect(main.queryByRole("region", { name: "フォルダなし" })).toBeNull();
      expect(screen.queryByText("この画面を使う権限がありません")).toBeNull();
      expect(
        reads.filter((url) => url.searchParams.get("view") === "manage"),
      ).toHaveLength(0);
      expect(departments).toHaveLength(0);
    },
  );

  it("#418 2-7 AC-1: FE-05 全体管理者の直接URLの管理対象を保ち、会社直属を経由せず選択した部署を取得する", async () => {
    respondFolderSession(
      [FOLDER_PERMISSION, "perm.workspace.create"],
      FOLDER_ADMIN,
    );
    respondFolderDepartments();
    const reads = respondFolderLists(() => folderPage([channelFolder(1)]));
    renderApp(`/channel-folders?scope=${FOLDER_DEPARTMENT.id}`);
    await screen.findByRole("region", { name: `フォルダ「${folderName(1)}」` });
    await waitFor(() => {
      const scope = screen.getByRole("combobox", { name: "管理対象" });
      if (!(scope instanceof HTMLSelectElement))
        throw new Error("管理対象の欄が select ではありません");
      expect(scope.value).toBe(FOLDER_DEPARTMENT.id);
    });
    expect(
      reads
        .filter((url) => url.searchParams.get("view") === "manage")
        .map((url) => url.pathname),
    ).toEqual([`/api/departments/${FOLDER_DEPARTMENT.id}/channel-folders`]);
  });
});
