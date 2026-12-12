import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it } from "vitest";
import { ReactivateDialog } from "./features/accounts/ReactivateDialog";
import {
  useDeactivateAccount,
  useTransferAccount,
} from "./features/accounts/useAccountLifecycle";
import { ReauthContext } from "./features/auth/ReauthProvider";
import { useDecideChannelRequest } from "./features/channel-requests/hooks/useDecideChannelRequest";
import { useChannelFolders } from "./features/channel-folders";
import { OwnDepartmentChannelsSection } from "./features/channel-folders/components/OwnDepartmentChannelsSection";
import { useJoinChannel } from "./features/channels/hooks/useJoinChannel";
import { useInviteToChannel } from "./features/channels/hooks/useInviteToChannel";
import {
  useArchiveChannel,
  useRestoreChannel,
  useUpdateChannel,
} from "./features/channels/hooks/useManageChannel";
import { useDepartmentMutations } from "./features/departments/useDepartmentMutations";
import {
  FOLDER_DEPARTMENT,
  FOLDER_OWNER,
  OTHER_FOLDER_DEPARTMENT,
  channelFolder,
  folderFailure,
  folderPage,
  respondFolderLists,
  respondFolderProfile,
  respondFolderSession,
} from "./test/channel-folder-handlers";
import {
  DISPLAY_JOINED,
  displayClient,
  displayLinkClassName,
  renderFolderDisplay,
} from "./test/channel-folder-display-harness";
import { server } from "./test/server";

// 再認証そのものは既存のテストの担当。このテストは、認証を終えて送った操作の成功／失敗を通す。
const reauth = {
  withReauth: <T,>(_title: string, operation: () => Promise<T>) => operation(),
};
const DATE = "2026-12-03T00:00:00.000Z";
const NEW_DEPARTMENT_NAME = "[UNIT_TEST]変更後の部署";
const NEW_FOLDER_NAME = "[UNIT_TEST]操作後のフォルダ";
const CHANNEL_PATH = `/api/channels/${DISPLAY_JOINED.id}`;
type Operation =
  | "join"
  | "invite"
  | "rename"
  | "description"
  | "archive"
  | "restore"
  | "approve"
  | "createDepartment"
  | "renameDepartment"
  | "changeOwner"
  | "transfer"
  | "deactivate";
type OperationCase = {
  kind: Operation;
  label: string;
  method: "post" | "patch" | "put";
  path: string;
  response: object | null;
  profile?: boolean;
};
const cases: OperationCase[] = [
  {
    kind: "join",
    label: "参加",
    method: "post",
    path: `${CHANNEL_PATH}/join`,
    response: {
      channelId: DISPLAY_JOINED.id,
      roomId: DISPLAY_JOINED.id,
      joinedAt: DATE,
    },
  },
  {
    kind: "invite",
    label: "招待",
    method: "post",
    path: `${CHANNEL_PATH}/invitations`,
    response: {
      channelId: DISPLAY_JOINED.id,
      userId: "testuser_invited",
      joinedAt: DATE,
    },
  },
  {
    kind: "rename",
    label: "チャンネル名の変更",
    method: "patch",
    path: CHANNEL_PATH,
    response: {
      id: DISPLAY_JOINED.id,
      name: "[UNIT_TEST]変更後",
      description: "",
      version: 2,
      updatedAt: DATE,
    },
  },
  {
    kind: "description",
    label: "説明の変更",
    method: "patch",
    path: CHANNEL_PATH,
    response: {
      id: DISPLAY_JOINED.id,
      name: DISPLAY_JOINED.name,
      description: "[UNIT_TEST]変更後",
      version: 2,
      updatedAt: DATE,
    },
  },
  {
    kind: "archive",
    label: "アーカイブ",
    method: "post",
    path: `${CHANNEL_PATH}/delete`,
    response: { id: DISPLAY_JOINED.id, version: 2, deletedAt: DATE },
  },
  {
    kind: "restore",
    label: "復元",
    method: "post",
    path: `${CHANNEL_PATH}/restore`,
    response: { id: DISPLAY_JOINED.id, version: 2, restoredAt: DATE },
  },
  {
    kind: "approve",
    label: "作成の承認",
    method: "post",
    path: "/api/channel-requests/test_request_419/approve",
    response: {
      requestId: "test_request_419",
      status: "approved",
      channelId: DISPLAY_JOINED.id,
      roomId: DISPLAY_JOINED.id,
    },
  },
  {
    kind: "createDepartment",
    label: "部署の作成",
    method: "post",
    path: "/api/departments",
    response: {
      id: FOLDER_DEPARTMENT.id,
      name: FOLDER_DEPARTMENT.name,
      description: "",
      ownerUserId: FOLDER_OWNER.id,
      dedicatedChannelId: "test_channel_dedicated",
      announcementChannelId: "test_channel_announcement",
      version: 1,
      createdAt: DATE,
    },
    profile: true,
  },
  {
    kind: "renameDepartment",
    label: "部署名の変更",
    method: "patch",
    path: `/api/admin/departments/${FOLDER_DEPARTMENT.id}`,
    response: {
      id: FOLDER_DEPARTMENT.id,
      name: NEW_DEPARTMENT_NAME,
      version: 2,
      updatedAt: DATE,
    },
    profile: true,
  },
  {
    kind: "changeOwner",
    label: "オーナーの交代",
    method: "put",
    path: `/api/departments/${FOLDER_DEPARTMENT.id}/owner`,
    response: {
      departmentId: FOLDER_DEPARTMENT.id,
      ownerUserId: "testuser_new_owner",
      version: 2,
      updatedAt: DATE,
    },
    profile: true,
  },
  {
    kind: "transfer",
    label: "異動",
    method: "post",
    path: "/api/admin/accounts/testuser_target/transfer",
    response: null,
    profile: true,
  },
  {
    kind: "deactivate",
    label: "無効化",
    method: "post",
    path: "/api/admin/accounts/testuser_target/deactivate",
    response: null,
    profile: true,
  },
];

function useOperations(): Record<Operation, () => Promise<unknown>> {
  const join = useJoinChannel();
  const invite = useInviteToChannel(DISPLAY_JOINED.id);
  const update = useUpdateChannel(DISPLAY_JOINED.id);
  const archive = useArchiveChannel(DISPLAY_JOINED.id);
  const restore = useRestoreChannel(DISPLAY_JOINED.id);
  const decide = useDecideChannelRequest();
  const departments = useDepartmentMutations();
  const transfer = useTransferAccount();
  const deactivate = useDeactivateAccount();
  return {
    join: () => join.mutateAsync(DISPLAY_JOINED.id),
    invite: () => invite.invite.mutateAsync("testuser_invited"),
    rename: () => update.mutateAsync({ version: 1, name: "[UNIT_TEST]変更後" }),
    description: () =>
      update.mutateAsync({ version: 1, description: "[UNIT_TEST]変更後" }),
    archive: () => archive.mutateAsync({ version: 1 }),
    restore: () => restore.mutateAsync(1),
    approve: () =>
      decide.decide.mutateAsync({
        kind: "approve",
        requestId: "test_request_419",
      }),
    createDepartment: () =>
      departments.create.mutateAsync({
        name: FOLDER_DEPARTMENT.name,
        description: "",
        ownerUserId: FOLDER_OWNER.id,
      }),
    renameDepartment: () =>
      departments.rename.mutateAsync({
        id: FOLDER_DEPARTMENT.id,
        version: FOLDER_DEPARTMENT.version,
        name: NEW_DEPARTMENT_NAME,
      }),
    changeOwner: () =>
      departments.changeOwner.mutateAsync({
        department: FOLDER_DEPARTMENT,
        assignment: { ownerUserId: "testuser_new_owner" },
      }),
    transfer: () =>
      transfer.mutateAsync({
        id: "testuser_target",
        departmentId: OTHER_FOLDER_DEPARTMENT.id,
      }),
    deactivate: () => deactivate.mutateAsync("testuser_target"),
  };
}

function FolderProbes() {
  const company = useChannelFolders(FOLDER_OWNER.id, "company", "normal");
  const other = useChannelFolders(
    FOLDER_OWNER.id,
    OTHER_FOLDER_DEPARTMENT.id,
    "normal",
  );
  const manage = useChannelFolders(
    FOLDER_OWNER.id,
    FOLDER_DEPARTMENT.id,
    "manage",
  );
  return (
    <>
      {[company, other, manage].map((query, index) => (
        <output key={index} data-testid={`refetch-probe-${index}`}>
          {query.data?.pages[0]?.items[0]?.name}
        </output>
      ))}
    </>
  );
}

function prepareRefetch() {
  const state = { changed: false, profileReads: 0 };
  const reads = respondFolderLists({
    normal: () =>
      folderPage([
        channelFolder(4191, {
          name: state.changed ? NEW_FOLDER_NAME : "[UNIT_TEST]操作前",
        }),
      ]),
    manage: () =>
      folderPage([
        channelFolder(4191, {
          name: state.changed ? NEW_FOLDER_NAME : "[UNIT_TEST]操作前",
        }),
      ]),
  });
  server.use(
    http.get("/api/me/profile", () => {
      state.profileReads += 1;
      return HttpResponse.json({
        ...FOLDER_OWNER,
        legalName: "testuser_profile",
        avatarVersion: null,
        email: "testuser_profile@example.com",
        extension: null,
        jobTitle: null,
        department: {
          id: FOLDER_DEPARTMENT.id,
          name: state.changed ? NEW_DEPARTMENT_NAME : FOLDER_DEPARTMENT.name,
        },
        status: { kind: "available", returnAt: null, message: null },
      });
    }),
  );
  return { state, reads };
}
function ObservedSidebar({ children }: { children: ReactNode }) {
  return (
    <ReauthContext.Provider value={reauth}>
      <OwnDepartmentChannelsSection linkClassName={displayLinkClassName} />
      <FolderProbes />
      {children}
    </ReauthContext.Provider>
  );
}
beforeEach(() => {
  respondFolderSession();
  respondFolderProfile();
});

it.each(cases)(
  "#419 2-7 AC-2: FE-14 $labelの成功で全範囲の通常・管理のフォルダ一覧を取り直す",
  async (operation) => {
    const { state, reads } = prepareRefetch();
    const client = displayClient();
    const { result } = renderHook(useOperations, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <ObservedSidebar>{children}</ObservedSidebar>
          </MemoryRouter>
        </QueryClientProvider>
      ),
    });
    await screen.findByText(`自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const before = reads.map(
      (url) => `${url.pathname}:${url.searchParams.get("view") ?? "normal"}`,
    );
    expect(new Set(before).size).toBe(4);
    const profilesBefore = state.profileReads;
    server.use(
      http[operation.method](operation.path, () => {
        state.changed = true;
        return operation.response === null
          ? new HttpResponse(null, { status: 204 })
          : HttpResponse.json(operation.response);
      }),
    );
    await act(async () => {
      await result.current[operation.kind]();
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const after = reads
      .slice(before.length)
      .map(
        (url) => `${url.pathname}:${url.searchParams.get("view") ?? "normal"}`,
      );
    for (const key of before) expect(after).toContain(key);
    for (const index of [0, 1, 2])
      expect(screen.getByTestId(`refetch-probe-${index}`).textContent).toBe(
        NEW_FOLDER_NAME,
      );
    if (operation.profile)
      expect(state.profileReads).toBeGreaterThan(profilesBefore);
    if (operation.kind === "renameDepartment")
      expect(
        screen.getByText(`自部署のチャンネル（${NEW_DEPARTMENT_NAME}）`),
      ).toBeTruthy();
  },
);

it.each(cases)(
  "#419 2-7 AC-2: FE-14 $labelの失敗ではフォルダもプロフィールも取り直さない",
  async (operation) => {
    const { reads, state } = prepareRefetch();
    const client = displayClient();
    const { result } = renderHook(useOperations, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <ObservedSidebar>{children}</ObservedSidebar>
          </MemoryRouter>
        </QueryClientProvider>
      ),
    });
    await waitFor(() => expect(reads.length).toBe(4));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const before = reads.length;
    const profileBefore = state.profileReads;
    server.use(
      http[operation.method](operation.path, () =>
        folderFailure(403, "[UNIT_TEST]操作できません"),
      ),
    );
    await act(async () => {
      await expect(result.current[operation.kind]()).rejects.toMatchObject({
        status: 403,
      });
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(reads).toHaveLength(before);
    expect(state.profileReads).toBe(profileBefore);
    expect(
      screen.getByText(`自部署のチャンネル（${FOLDER_DEPARTMENT.name}）`),
    ).toBeTruthy();
  },
);

it.each([true, false])(
  "#419 2-7 AC-2: FE-14 再有効化の成功=%sでフォルダ一覧の取り直しを出し分ける",
  async (success) => {
    const { reads, state } = prepareRefetch();
    server.use(
      http.get("/api/admin/accounts/department-options", () =>
        HttpResponse.json({ items: [FOLDER_DEPARTMENT] }),
      ),
      http.post("/api/admin/accounts/testuser_target/reactivate", () => {
        if (!success)
          return folderFailure(409, "[UNIT_TEST]再有効化できません");
        state.changed = true;
        return HttpResponse.json({
          id: "testuser_target",
          initialPassword: "UNIT_TEST_temporary_419",
        });
      }),
    );
    const account = {
      id: "testuser_target",
      loginId: "testuser_target",
      displayName: "testuser_target",
      department: FOLDER_DEPARTMENT,
      email: "testuser_target@example.com",
      extension: null,
      jobTitle: null,
      active: false,
      mustChangePassword: false,
      createdAt: DATE,
    };
    const { user, client } = renderFolderDisplay(
      <ObservedSidebar>
        <ReactivateDialog
          account={account}
          onClose={() => undefined}
          onDone={() => undefined}
        />
      </ObservedSidebar>,
    );
    await screen.findByRole("option", { name: FOLDER_DEPARTMENT.name });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const before = reads.length;
    const profileBefore = state.profileReads;
    const field = screen.getByRole("combobox", { name: "所属部署" });
    const select = field;
    if (!(select instanceof HTMLSelectElement))
      throw new Error("所属部署が select ではありません");
    await user.selectOptions(field, FOLDER_DEPARTMENT.id);
    await user.click(screen.getByRole("button", { name: "再有効化する" }));
    if (success) {
      await screen.findByText("一時パスワード", { exact: true });
      await waitFor(() => expect(reads.length).toBeGreaterThan(before));
      await waitFor(() => {
        expect(state.profileReads).toBeGreaterThan(profileBefore);
        for (const index of [0, 1, 2])
          expect(screen.getByTestId(`refetch-probe-${index}`).textContent).toBe(
            NEW_FOLDER_NAME,
          );
      });
    } else {
      expect((await screen.findByRole("alert")).textContent).toContain(
        "[UNIT_TEST]再有効化できません",
      );
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(reads).toHaveLength(before);
      expect(state.profileReads).toBe(profileBefore);
    }
  },
);
