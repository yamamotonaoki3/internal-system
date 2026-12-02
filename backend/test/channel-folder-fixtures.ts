// #418 の DB テスト専用。識別子で後始末し、本番の定義から期待値を作らない。
import { env } from "cloudflare:workers";
import { createChannelFolderRepository } from "../src/db/channel-folder.repository";
import { withDatabase } from "../src/db/database";
import type { CursorPayload } from "../src/lib/cursor";
import {
  insertChannel,
  insertMember,
  makeGlobalAdmin,
  makeOwner,
} from "./department-fixtures";
import { insertUser, testId } from "./role-fixtures";

export const FOLDER_TAG = "[UNIT_TEST_418]DB";
export const FOLDER_NOW = "2026-12-03T00:00:00.000Z";
export const folderTrace = () => `unit-test-418-db-${crypto.randomUUID()}`;

export function folderErrorText(error: unknown): string {
  const messages: string[] = [];
  const seen = new Set<Error>();
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    messages.push(current.message);
    current = current.cause;
  }
  return messages.join("\n");
}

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
  purpose: string;
  joined: boolean;
};
export type FolderPage = {
  items: (Folder & { channels: FolderChannel[] })[];
  unfiledChannels: FolderChannel[];
  nextCursor: string | null;
};
type ActorInput = { actorId: string; traceId: string };
type FolderInput = ActorInput & { folderId: string };
export type FolderMoveInput = FolderInput & {
  version: number;
  direction: "up" | "down";
  neighborId: string;
  neighborVersion: number;
};

// 計画が未指定だった入口。実装の型がこの契約と違えば型チェックでも検出する。
export interface FolderRepositoryContract {
  create(
    input: ActorInput & {
      id: string;
      departmentId: string | null;
      name: string;
    },
  ): Promise<Folder | null>;
  rename(
    input: FolderInput & { name: string; version: number },
  ): Promise<Folder | null>;
  delete(input: FolderInput): Promise<boolean>;
  putChannel(input: FolderInput & { channelId: string }): Promise<boolean>;
  removeChannel(input: FolderInput & { channelId: string }): Promise<boolean>;
  move(input: FolderMoveInput): Promise<{ items: Folder[] } | null>;
  list(
    actorId: string,
    departmentId: string | null,
    options: {
      view: "normal" | "manage";
      limit: number;
      cursor?: CursorPayload;
    },
  ): Promise<FolderPage>;
}

export function withFolders<T>(
  run: (repository: FolderRepositoryContract) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createChannelFolderRepository(db)));
}

async function department(label: string, active = true) {
  const id = testId("FDEP");
  const name = `${FOLDER_TAG}${label}`;
  await env.DB.prepare(
    "INSERT INTO departments (id, name, name_normalized, is_active, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, name, name.toLowerCase(), active ? 1 : 0, FOLDER_NOW)
    .run();
  return id;
}

export async function seedFolderScenario() {
  await cleanupFolderScenario();
  const deptA = await department("部署A");
  const deptB = await department("部署B");
  const inactiveDept = await department("無効部署", false);
  const people: Record<string, string> = {};
  for (const [label, dept] of [
    ["admin", deptA],
    ["ownerA", deptA],
    ["ownerB", deptB],
    ["member", deptA],
    ["member2", deptA],
    ["inactive", deptA],
  ] as const) {
    const login = `testuser_418db_${label.toLowerCase()}`;
    const id = await insertUser(login, dept, {
      isActive: label !== "inactive",
    });
    await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
      .bind(login, id)
      .run();
    people[label] = id;
  }
  const { admin, ownerA, ownerB, member, member2, inactive } = people;
  if (!admin || !ownerA || !ownerB || !member || !member2 || !inactive)
    throw new Error("#418 の利用者の準備が不足しています");
  await makeGlobalAdmin(admin);
  await makeOwner(ownerA, deptA);
  await makeOwner(ownerB, deptB);
  return {
    deptA,
    deptB,
    inactiveDept,
    admin,
    ownerA,
    ownerB,
    member,
    member2,
    inactive,
  };
}

export type FolderScenario = Awaited<ReturnType<typeof seedFolderScenario>>;

export async function insertFolder(
  departmentId: string | null,
  createdBy: string,
  label: string,
  sortOrder = 1,
) {
  const id = testId("FLDR");
  const name = `${FOLDER_TAG}${label}`;
  await env.DB.prepare(
    "INSERT INTO channel_folders (id, department_id, name, name_key, sort_order, version, created_by) VALUES (?, ?, ?, ?, ?, 1, ?)",
  )
    .bind(id, departmentId, name, name.toLowerCase(), sortOrder, createdBy)
    .run();
  return id;
}

export async function insertFolderItem(folderId: string, channelId: string) {
  await env.DB.prepare(
    "INSERT INTO channel_folder_items (folder_id, channel_id) VALUES (?, ?)",
  )
    .bind(folderId, channelId)
    .run();
}

export async function folderChannel(
  departmentId: string | null,
  label: string,
  options: {
    visibility?: "public" | "private";
    purpose?: "normal" | "case" | "announcement";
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
  for (const user of options.members ?? []) await insertMember(id, user);
  return id;
}

export async function folderRows(
  departmentId: string | null,
): Promise<
  { id: string; name: string; sort_order: number; version: number }[]
> {
  return (
    await env.DB.prepare(
      "SELECT id, name, sort_order, version FROM channel_folders WHERE department_id IS ? ORDER BY sort_order, id",
    )
      .bind(departmentId)
      .all<{ id: string; name: string; sort_order: number; version: number }>()
  ).results;
}

export async function folderItems(): Promise<
  { channel_id: string; folder_id: string }[]
> {
  return (
    await env.DB.prepare(
      "SELECT channel_id, folder_id FROM channel_folder_items ORDER BY channel_id",
    ).all<{ channel_id: string; folder_id: string }>()
  ).results;
}

export async function folderAudits(): Promise<
  { action: string; target_id: string; detail: string | null }[]
> {
  return (
    await env.DB.prepare(
      "SELECT action, target_id, detail FROM audit_logs WHERE trace_id LIKE 'unit-test-418-db-%' ORDER BY id",
    ).all<{ action: string; target_id: string; detail: string | null }>()
  ).results;
}

export async function folderSnapshot(departmentId: string | null) {
  return {
    folders: await folderRows(departmentId),
    items: await folderItems(),
    audits: await folderAudits(),
  };
}

export const createFolder = (
  departmentId: string | null,
  actorId: string,
  name: string,
) =>
  withFolders((r) =>
    r.create({
      id: testId("NEWFLDR"),
      departmentId,
      name,
      actorId,
      traceId: folderTrace(),
    }),
  );
export const listFolders = (
  actorId: string,
  departmentId: string | null,
  view: "normal" | "manage" = "normal",
  cursor?: CursorPayload,
) =>
  withFolders((r) =>
    r.list(actorId, departmentId, {
      view,
      limit: 20,
      ...(cursor ? { cursor } : {}),
    }),
  );

export async function removeFolderOwner(userId: string) {
  await env.DB.prepare(
    "DELETE FROM user_role_assignments WHERE user_id = ? AND scope_type = 'department'",
  )
    .bind(userId)
    .run();
}

export async function disableFolderUser(userId: string) {
  await env.DB.prepare(
    "UPDATE users SET is_active = 0, deactivated_at = ? WHERE id = ?",
  )
    .bind(FOLDER_NOW, userId)
    .run();
}

export async function cleanupFolderScenario() {
  // 対象の文字列は固定。SQL の識別子を利用者から受け取らない。
  const roomIds: { room_id: string }[] = (
    await env.DB.prepare(
      "SELECT room_id FROM channels WHERE name LIKE '[UNIT!_TEST!_418]DB%' ESCAPE '!'",
    ).all<{ room_id: string }>()
  ).results;
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM channel_folder_items WHERE folder_id IN (SELECT id FROM channel_folders WHERE name LIKE '[UNIT!_TEST!_418]DB%' ESCAPE '!') OR channel_id IN (SELECT room_id FROM channels WHERE name LIKE '[UNIT!_TEST!_418]DB%' ESCAPE '!')",
    ),
    env.DB.prepare(
      "DELETE FROM channel_folders WHERE name LIKE '[UNIT!_TEST!_418]DB%' ESCAPE '!' OR created_by IN (SELECT id FROM users WHERE login_id LIKE 'testuser!_418db!_%' ESCAPE '!')",
    ),
    env.DB.prepare(
      "DELETE FROM audit_logs WHERE trace_id LIKE 'unit-test-418-db-%'",
    ),
    env.DB.prepare(
      "DELETE FROM channel_members WHERE channel_id IN (SELECT room_id FROM channels WHERE name LIKE '[UNIT!_TEST!_418]DB%' ESCAPE '!') OR user_id IN (SELECT id FROM users WHERE login_id LIKE 'testuser!_418db!_%' ESCAPE '!')",
    ),
    env.DB.prepare(
      "DELETE FROM channels WHERE name LIKE '[UNIT!_TEST!_418]DB%' ESCAPE '!'",
    ),
    ...roomIds.map(({ room_id }) =>
      env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(room_id),
    ),
    env.DB.prepare(
      "DELETE FROM user_role_assignments WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'testuser!_418db!_%' ESCAPE '!')",
    ),
    env.DB.prepare(
      "DELETE FROM users WHERE login_id LIKE 'testuser!_418db!_%' ESCAPE '!'",
    ),
    env.DB.prepare(
      "DELETE FROM departments WHERE name LIKE '[UNIT!_TEST!_418]DB%' ESCAPE '!'",
    ),
  ]);
}
