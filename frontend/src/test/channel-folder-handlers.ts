// #418：共通フォルダの画面テスト用。架空のデータと MSW の応答だけを置く。
import { http, HttpResponse, type HttpResponseResolver } from "msw";
import { server } from "./server";

const testEntityId = (kind: "A" | "B" | "C" | "D" | "F", n: number) =>
  `01JTE418${kind}${String(n).padStart(17, "0")}`;

export const FOLDER_PERMISSION = "perm.channel.folder.manage";
export const FOLDER_OWNER = {
  id: testEntityId("A", 1),
  displayName: "testuser_418_owner",
  loginId: "testuser_418_owner",
};
export const FOLDER_ADMIN = {
  id: testEntityId("B", 1),
  displayName: "testuser_418_admin",
  loginId: "testuser_418_admin",
};
export const FOLDER_DEPARTMENT = {
  id: testEntityId("D", 1),
  name: "[UNIT_TEST_418]自部署",
  isActive: true,
  ownerUserId: FOLDER_OWNER.id,
  ownerDisplayName: FOLDER_OWNER.displayName,
  memberCount: 2,
  version: 1,
  dedicatedChannelId: null,
  announcementChannelId: null,
};
export const OTHER_FOLDER_DEPARTMENT = {
  ...FOLDER_DEPARTMENT,
  id: testEntityId("D", 2),
  name: "[UNIT_TEST_418]他部署",
};

export type FolderChannel = {
  id: string;
  name: string;
  visibility: "public" | "private";
  purpose:
    "normal" | "department" | "company_general" | "announcement" | "case";
  joined: boolean;
};
export type TestChannelFolder = {
  id: string;
  name: string;
  sortOrder: number;
  version: number;
  channels: FolderChannel[];
};
export type TestChannelFolderPage = {
  items: TestChannelFolder[];
  unfiledChannels: FolderChannel[];
  nextCursor: string | null;
  canManage: boolean;
};

export const folderId = (n: number) => testEntityId("F", n);
export const folderName = (n: number) => `[UNIT_TEST_418]フォルダ${n}`;
export const folderChannelId = (n: number) => testEntityId("C", n);

export function folderChannel(
  n: number,
  changes: Partial<FolderChannel> = {},
): FolderChannel {
  return {
    id: folderChannelId(n),
    name: `[UNIT_TEST_418]チャンネル${n}`,
    visibility: "public",
    purpose: "normal",
    joined: true,
    ...changes,
  };
}

export function channelFolder(
  n: number,
  changes: Partial<TestChannelFolder> = {},
): TestChannelFolder {
  return {
    id: folderId(n),
    name: folderName(n),
    sortOrder: n,
    version: 3,
    channels: [],
    ...changes,
  };
}

export function folderPage(
  items: TestChannelFolder[] = [],
  unfiledChannels: FolderChannel[] = [],
  changes: Partial<TestChannelFolderPage> = {},
): TestChannelFolderPage {
  return {
    items,
    unfiledChannels,
    nextCursor: null,
    canManage: true,
    ...changes,
  };
}

export function folderSession(
  permissions: string[] = [FOLDER_PERMISSION],
  user = FOLDER_OWNER,
) {
  return {
    user,
    permissions,
    mustChangePassword: false,
    reauthenticatedAt: null,
  };
}

export function respondFolderSession(
  permissions: string[] = [FOLDER_PERMISSION],
  user = FOLDER_OWNER,
) {
  server.use(
    http.get("/api/auth/session", () =>
      HttpResponse.json(folderSession(permissions, user)),
    ),
  );
}

export function respondFolderProfile(
  department: { id: string; name: string } | null = FOLDER_DEPARTMENT,
  user = FOLDER_OWNER,
) {
  server.use(
    http.get("/api/me/profile", () =>
      HttpResponse.json({
        ...user,
        legalName: "testuser_418_profile",
        avatarVersion: null,
        email: "testuser_418@example.com",
        extension: null,
        jobTitle: null,
        department,
        status: { kind: "available", returnAt: null, message: null },
      }),
    ),
  );
}

type FolderResponder = (
  url: URL,
  call: number,
) =>
  TestChannelFolderPage | Response | Promise<TestChannelFolderPage | Response>;

export function respondFolderLists(
  responder:
    | FolderResponder
    | {
        normal: FolderResponder;
        manage: FolderResponder;
      } = () => folderPage(),
) {
  const calls: URL[] = [];
  const counts = { normal: 0, manage: 0 };
  const handler: HttpResponseResolver = async ({ request }) => {
    const url = new URL(request.url);
    calls.push(url);
    const view =
      url.searchParams.get("view") === "manage" ? "manage" : "normal";
    counts[view] += 1;
    // 既存の関数形式は管理用。社員の画面に管理用の非公開データを返さない。
    const serve =
      typeof responder === "function"
        ? view === "manage"
          ? responder
          : () => folderPage([], [], { canManage: false })
        : responder[view];
    const result = await serve(url, counts[view]);
    return result instanceof Response ? result : HttpResponse.json(result);
  };
  server.use(
    http.get("/api/company/channel-folders", handler),
    http.get("/api/departments/:departmentId/channel-folders", handler),
  );
  return calls;
}

export function respondFolderDepartments(
  responder: (url: URL) => {
    items: (typeof FOLDER_DEPARTMENT)[];
    nextCursor: string | null;
  } = () => ({
    items: [FOLDER_DEPARTMENT, OTHER_FOLDER_DEPARTMENT],
    nextCursor: null,
  }),
) {
  const calls: URL[] = [];
  server.use(
    http.get("/api/admin/departments", ({ request }) => {
      const url = new URL(request.url);
      calls.push(url);
      return HttpResponse.json(responder(url));
    }),
  );
  return calls;
}

export type FolderWrite = { method: string; path: string; body: unknown };

export function respondFolderWrites(
  responder: (request: FolderWrite) => Response | Promise<Response>,
) {
  const calls: FolderWrite[] = [];
  const handler: HttpResponseResolver = async ({ request }) => {
    const text = await request.text();
    const body: unknown = text === "" ? null : JSON.parse(text);
    const sent = {
      method: request.method,
      path: new URL(request.url).pathname,
      body,
    };
    calls.push(sent);
    return responder(sent);
  };
  server.use(
    http.post("/api/company/channel-folders", handler),
    http.post("/api/departments/:departmentId/channel-folders", handler),
    http.patch("/api/channel-folders/:folderId", handler),
    http.delete("/api/channel-folders/:folderId", handler),
    http.put("/api/channel-folders/:folderId/channels/:channelId", handler),
    http.delete("/api/channel-folders/:folderId/channels/:channelId", handler),
    http.post("/api/channel-folders/:folderId/move", handler),
  );
  return calls;
}

export function folderFailure(
  status: number,
  message: string,
  fields?: string[],
) {
  return HttpResponse.json(
    {
      code:
        status === 422
          ? "VALIDATION_ERROR"
          : status === 403
            ? "FORBIDDEN"
            : "CONFLICT",
      message,
      ...(fields === undefined ? {} : { fields }),
    },
    { status },
  );
}

export function deferredFolderResponse() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

export const literalFolderInput = (text: string) => text.replaceAll("[", "[[");
