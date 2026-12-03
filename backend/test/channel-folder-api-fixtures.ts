// #418: API 専用の架空データ。識別子を条件に、依存する行から後始末する。
import { env } from "cloudflare:workers";
import { expect, vi } from "vitest";
import {
  withChannelFolders,
  type ChannelFolderRepository,
} from "../src/db/channel-folder.repository";
import { withRoleAssignments } from "../src/db/role-assignment.repository";
import { ROLE_IDS } from "../src/lib/permissions";
import { createLogger } from "../src/lib/logger/logger";
import { createAppAuthorizer } from "../src/services/authorizer";
import { createChannelFolderService } from "../src/services/channel-folder.service";
import { apiRequest } from "./api-request";
import {
  insertChannel,
  insertMember,
  makeGlobalAdmin,
  makeOwner,
} from "./department-fixtures";
import { insertModifyUser } from "./message-modify-fixtures";
import { testId } from "./role-fixtures";

export const FOLDER_TAG = "[UNIT_TEST_418]API";
export const FOLDER_NOW = "2026-12-03T00:00:00.000Z";
export const FOLDER_MESSAGES = {
  duplicate: "同じ名前のフォルダがあります",
  announcement: "お知らせのチャンネルはフォルダに入れられません",
  edge: "これ以上動かせません",
  version: "ほかの人が先に変更しました。読み込み直してください",
} as const;
export type Folder = {
  id: string;
  name: string;
  sortOrder: number;
  version: number;
};
export type FolderChannel = {
  id: string;
  name: string;
  visibility: "public" | "private";
  purpose: "normal" | "department" | "announcement" | "company_general";
  joined: boolean;
};
export type FolderPage = {
  items: (Folder & { channels: FolderChannel[] })[];
  unfiledChannels: FolderChannel[];
  nextCursor: string | null;
  canManage: boolean;
};

async function department(label: string) {
  const id = testId("418APIDEPT");
  const name = `${FOLDER_TAG}${label}`;
  await env.DB.prepare(
    "INSERT INTO departments (id, name, name_normalized, is_active, created_at, description, version, updated_at) VALUES (?, ?, ?, 1, ?, '', 1, ?)",
  )
    .bind(id, name, name.toLowerCase(), FOLDER_NOW, FOLDER_NOW)
    .run();
  const dedicatedChannelId = await folderChannel(id, `${label}専用`, {
    purpose: "department",
  });
  const announcementChannelId = await folderChannel(id, `${label}お知らせ`, {
    purpose: "announcement",
  });
  return { id, dedicatedChannelId, announcementChannelId };
}

export async function folderChannel(
  departmentId: string | null,
  label: string,
  options: {
    purpose?:
      "normal" | "department" | "announcement" | "company_general" | "case";
    visibility?: "public" | "private";
    archived?: boolean;
    members?: string[];
  } = {},
) {
  const id = await insertChannel({
    name: `${FOLDER_TAG}${label}`,
    departmentId,
    purpose: options.purpose ?? "normal",
    visibility: options.visibility ?? "public",
    archived: options.archived,
  });
  for (const userId of options.members ?? []) await insertMember(id, userId);
  return id;
}

export async function folderScenario() {
  await cleanupFolderScenario();
  const logLines: string[] = [];
  const capture = (...values: unknown[]) => {
    logLines.push(values.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  const a = await department("部署A");
  const b = await department("部署B");
  const admin = await insertModifyUser("testuser_418api_admin", a.id);
  const owner = await insertModifyUser("testuser_418api_owner", a.id);
  const otherOwner = await insertModifyUser(
    "testuser_418api_other_owner",
    b.id,
  );
  const member = await insertModifyUser("testuser_418api_member", a.id);
  const second = await insertModifyUser("testuser_418api_second", a.id);
  await env.DB.prepare(
    "UPDATE users SET display_name = login_id WHERE login_id LIKE 'testuser!_418api!_%' ESCAPE '!'",
  ).run();
  await makeGlobalAdmin(admin.userId);
  await makeOwner(owner.userId, a.id);
  await makeOwner(otherOwner.userId, b.id);
  return { a, b, admin, owner, otherOwner, member, second, logLines };
}
export type FolderScenario = Awaited<ReturnType<typeof folderScenario>>;

export async function withFolderReadAuthorizationRace(
  s: FolderScenario,
  change: "owner-change" | "deactivate",
  run: (
    service: ReturnType<typeof createChannelFolderService>,
  ) => Promise<void>,
) {
  let authorized = false;
  await withChannelFolders(env, (repo: ChannelFolderRepository) =>
    withRoleAssignments(env, async (roleAssignments) => {
      const base = createAppAuthorizer(roleAssignments, {
        logger: createLogger({ traceId: "unit-auth-418-read-race" }),
      });
      const authorizer = {
        can: base.can,
        async authorize(...args: Parameters<typeof base.authorize>) {
          await base.authorize(...args);
          if (authorized) return;
          authorized = true;
          if (change === "owner-change") {
            await env.DB.prepare(
              "UPDATE user_role_assignments SET user_id = ? WHERE user_id = ? AND role_id = ? AND department_id = ?",
            )
              .bind(s.second.userId, s.owner.userId, ROLE_IDS.owner, s.a.id)
              .run();
          } else {
            await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
              .bind(s.owner.userId)
              .run();
          }
        },
      };
      const service = createChannelFolderService(repo, {
        authorizer,
        roleAssignments,
      });
      await run(service);
    }),
  );
  return authorized;
}

export const folderListPath = (departmentId: string | null) =>
  departmentId === null
    ? "/api/company/channel-folders"
    : `/api/departments/${departmentId}/channel-folders`;
export const folderPath = (id: string) => `/api/channel-folders/${id}`;
export const folderItemPath = (folderId: string, channelId: string) =>
  `${folderPath(folderId)}/channels/${channelId}`;

export async function createFolder(
  departmentId: string | null,
  token: string,
  label: string,
): Promise<Folder> {
  const response = await apiRequest("POST", folderListPath(departmentId), {
    token,
    body: { name: `${FOLDER_TAG}${label}` },
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Folder;
}

export async function folderPage(
  departmentId: string | null,
  token: string,
  query = "",
): Promise<FolderPage> {
  const response = await apiRequest(
    "GET",
    `${folderListPath(departmentId)}${query}`,
    { token },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as FolderPage;
}

export async function putFolderChannel(
  folderId: string,
  channelId: string,
  token: string,
) {
  const response = await apiRequest(
    "PUT",
    folderItemPath(folderId, channelId),
    { token },
  );
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
}

export async function folderRow(id: string) {
  return env.DB.prepare(
    "SELECT id, department_id, name, name_key, sort_order, version FROM channel_folders WHERE id = ?",
  )
    .bind(id)
    .first<{
      id: string;
      department_id: string | null;
      name: string;
      name_key: string;
      sort_order: number;
      version: number;
    }>();
}

export async function folderAudits(id: string): Promise<
  {
    actor_id: string | null;
    action: string;
    target_type: string;
    target_id: string | null;
    result: string;
    detail: string | null;
  }[]
> {
  return (
    await env.DB.prepare(
      "SELECT actor_id, action, target_type, target_id, result, detail FROM audit_logs WHERE target_type = 'channel_folder' AND target_id = ? ORDER BY occurred_at, id",
    )
      .bind(id)
      .all<{
        actor_id: string | null;
        action: string;
        target_type: string;
        target_id: string | null;
        result: string;
        detail: string | null;
      }>()
  ).results;
}

export async function expectFolderAudit(
  id: string,
  actorId: string,
  action: string,
  detail: Record<string, unknown>,
) {
  const rows = (await folderAudits(id)).filter((row) => row.action === action);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    actor_id: actorId,
    action,
    target_type: "channel_folder",
    target_id: id,
    result: "success",
  });
  expect(JSON.parse(rows[0]?.detail ?? "null")).toEqual(detail);
}

export async function folderState() {
  const folders = await env.DB.prepare(
    "SELECT * FROM channel_folders ORDER BY id",
  ).all<Record<string, unknown>>();
  const items = await env.DB.prepare(
    "SELECT * FROM channel_folder_items ORDER BY channel_id",
  ).all<Record<string, unknown>>();
  const audits = await env.DB.prepare(
    "SELECT * FROM audit_logs WHERE target_type = 'channel_folder' ORDER BY id",
  ).all<Record<string, unknown>>();
  return {
    folders: folders.results,
    items: items.results,
    audits: audits.results,
  };
}

/** 生のカーソルを作るのは異常な入力の再現だけ。期待する値を本番のエンコーダーから作らない。 */
export function folderCursor(v: string | number, id: string) {
  return btoa(JSON.stringify({ v, id }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function cleanupFolderScenario() {
  const users =
    "SELECT id FROM users WHERE login_id LIKE 'testuser!_418api!_%' ESCAPE '!'";
  const departments =
    "SELECT id FROM departments WHERE name LIKE '[UNIT!_TEST!_418]API%' ESCAPE '!'";
  const channels = `SELECT room_id FROM channels WHERE department_id IN (${departments}) OR name LIKE '[UNIT!_TEST!_418]API%' ESCAPE '!'`;
  const rooms: { room_id: string }[] = (
    await env.DB.prepare(channels).all<{ room_id: string }>()
  ).results;
  try {
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM channel_folder_items WHERE folder_id IN (SELECT id FROM channel_folders WHERE created_by IN (${users}) OR department_id IN (${departments})) OR channel_id IN (${channels})`,
      ),
      env.DB.prepare(
        `DELETE FROM channel_folders WHERE created_by IN (${users}) OR department_id IN (${departments})`,
      ),
      env.DB.prepare(`DELETE FROM audit_logs WHERE actor_id IN (${users})`),
      env.DB.prepare(
        `DELETE FROM channel_members WHERE user_id IN (${users}) OR channel_id IN (${channels})`,
      ),
      env.DB.prepare(`DELETE FROM channels WHERE room_id IN (${channels})`),
      ...rooms.map(({ room_id }) =>
        env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(room_id),
      ),
      env.DB.prepare(`DELETE FROM sessions WHERE user_id IN (${users})`),
      env.DB.prepare(
        `DELETE FROM user_role_assignments WHERE user_id IN (${users})`,
      ),
      env.DB.prepare(`DELETE FROM users WHERE id IN (${users})`),
      env.DB.prepare(`DELETE FROM departments WHERE id IN (${departments})`),
    ]);
  } finally {
    vi.restoreAllMocks();
  }
}
