import { env } from "cloudflare:workers";
import { deletePurgedRow } from "../src/db/attachment-delete.sql";
import { withDatabase } from "../src/db/database";
import { apiRequest, insertReadyUser } from "./api-request";
import { insertClient } from "./case-request-fixtures";
import { joinedAt, seedCase } from "./case-fixtures";
import {
  insertChannel,
  insertMember,
  makeGlobalAdmin,
  makeOwner,
} from "./department-fixtures";
import { insertDm } from "./dm-fixtures";
import {
  cleanupRelatedReadsRooms,
  insertAttachmentRow,
  insertMessageRow,
} from "./related-reads-fixtures";
import { insertDepartment, testId } from "./role-fixtures";

export const ITEMS = "/api/me/personal-items";
export const FOLDERS = "/api/me/personal-folders";
export const TAG = "[UNIT_TEST]420 ";
export const AT = "2026-12-03T00:00:00.000Z";

export function purgePersonalAttachment(attachmentId: string) {
  return withDatabase(env, (db) => deletePurgedRow(db, attachmentId));
}

async function person(suffix: string, department: string) {
  const login = `testuser_420_${suffix}`;
  const user = await insertReadyUser(login, department);
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
    .bind(login, user.userId)
    .run();
  return user;
}

export function channel(
  name: string,
  departmentId: string,
  visibility: "public" | "private" = "public",
) {
  return insertChannel({
    name: TAG + name,
    departmentId,
    visibility,
    purpose: "normal",
  });
}

export async function seedPeople() {
  const department = await insertDepartment("420 部署");
  const a = await person("a", department);
  const b = await person("b", department);
  const admin = await person("admin", department);
  const owner = await person("owner", department);
  await makeGlobalAdmin(admin.userId);
  await makeOwner(owner.userId, department);
  return { a, b, admin, owner, department };
}

export async function seedTargets(
  people: Awaited<ReturnType<typeof seedPeople>>,
) {
  const { a, b, department } = people;
  const publicRoom = await channel("公開", department);
  const privateRoom = await channel("非公開", department, "private");
  await insertMember(privateRoom, a.userId);
  await insertMember(privateRoom, people.owner.userId);
  const dm = await insertDm(a.userId, b.userId);
  const client = await insertClient("420 取引先", { code: "XYZ" });
  const project = await seedCase({
    n: 420,
    clientId: client.id,
    code: client.code,
    title: TAG + "案件件名",
    createdBy: a.userId,
    departmentIds: [department],
    members: [{ userId: a.userId, joinedAt: joinedAt(1) }],
  });
  const parent = testId("420PARENT");
  const message = testId("420REPLY");
  await insertMessageRow({
    id: parent,
    roomId: privateRoom,
    senderId: a.userId,
  });
  await insertMessageRow({
    id: message,
    roomId: privateRoom,
    senderId: a.userId,
    parentId: parent,
  });
  const file = await insertAttachmentRow({
    id: testId("420ATTACH"),
    roomId: privateRoom,
    uploaderId: a.userId,
    messageId: message,
    threadParentId: parent,
    originalName: TAG + "添付.txt",
  });
  const pending = await insertAttachmentRow({
    id: testId("420PEND"),
    roomId: privateRoom,
    uploaderId: a.userId,
  });
  return {
    publicRoom,
    privateRoom,
    dm,
    client,
    project,
    parent,
    message,
    file,
    pending,
  };
}

export async function cleanupPersonalSpace() {
  const users =
    "SELECT id FROM users WHERE login_id LIKE 'testuser!_420!_%' ESCAPE '!'";
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'personal_items'",
  ).first();
  if (tables !== null) {
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM personal_items WHERE user_id IN (${users})`),
      env.DB.prepare(
        `DELETE FROM personal_folders WHERE user_id IN (${users})`,
      ),
    ]);
  }
  const rooms = await env.DB.prepare(
    `SELECT room_id AS id FROM channels WHERE name LIKE ?
    UNION SELECT channel_id FROM cases WHERE title LIKE ?
    UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (${users})`,
  )
    .bind(`${TAG}%`, `${TAG}%`)
    .all<{ id: string }>();
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM case_departments WHERE case_id IN (SELECT id FROM cases WHERE title LIKE ?)",
    ).bind(`${TAG}%`),
    env.DB.prepare("DELETE FROM cases WHERE title LIKE ?").bind(`${TAG}%`),
  ]);
  await cleanupRelatedReadsRooms(rooms.results.map((room) => room.id));
  await env.DB.prepare(
    "DELETE FROM clients WHERE name = '[UNIT_TEST]420 取引先'",
  ).run();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM audit_logs WHERE actor_id IN (${users})`),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id IN (${users})`),
    env.DB.prepare(
      `DELETE FROM user_role_assignments WHERE user_id IN (${users})`,
    ),
    env.DB.prepare(`DELETE FROM users WHERE id IN (${users})`),
    env.DB.prepare(
      "DELETE FROM departments WHERE name = '[UNIT_TEST]420 部署'",
    ),
  ]);
}

export const itemList = (folder = "none") => `${ITEMS}?folder=${folder}`;

export function register(
  token: string,
  targetType: string,
  targetId: string,
  folderId?: string | null,
) {
  return apiRequest("POST", ITEMS, {
    token,
    body: { targetType, targetId, folderId },
  });
}

export async function makeFolder(token: string, name: string) {
  const response = await apiRequest("POST", FOLDERS, { token, body: { name } });
  if (response.status !== 201)
    throw new Error(`フォルダの作成は ${response.status} でした`);
  return (await response.json()) as { id: string; name: string };
}

export async function makeItem(
  token: string,
  targetType: string,
  targetId: string,
  folderId?: string,
) {
  const response = await register(token, targetType, targetId, folderId);
  if (response.status !== 201)
    throw new Error(`登録は ${response.status} でした`);
  return (await response.json()) as { itemId: string; folderId: string | null };
}

export async function insertPersonalFolder(
  userId: string,
  name: string,
  nameKey: string,
) {
  const id = testId("420FOLDER");
  await env.DB.prepare(
    "INSERT INTO personal_folders (id, user_id, name, name_key) VALUES (?, ?, ?, ?)",
  )
    .bind(id, userId, name, nameKey)
    .run();
  return id;
}

export function personalItemStatement(input: {
  id: string;
  userId: string;
  type: string;
  targetId: string;
  roomId: string;
  folderId?: string | null;
}) {
  return env.DB.prepare(
    "INSERT INTO personal_items (id, user_id, target_type, target_id, access_room_id, folder_id) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(
    input.id,
    input.userId,
    input.type,
    input.targetId,
    input.roomId,
    input.folderId ?? null,
  );
}
