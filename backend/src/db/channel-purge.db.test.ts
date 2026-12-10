import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import {
  attachmentRow,
  insertAttachmentRow,
} from "../../test/attachment-fixtures";
import {
  ARCHIVED_AT,
  insertManagedChannel,
  manageAudits,
  managedChannelRow,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  canPurgeAs,
  cleanupPurgeScenario,
  purgeRecord,
} from "../../test/channel-purge-fixtures";
import { makeGlobalAdmin, makeOwner } from "../../test/department-fixtures";
import { deactivateUser } from "../../test/dm-fixtures";
import { insertMessage, messageIds, ulidAt } from "../../test/message-fixtures";
import { insertDepartment, insertUser, testId } from "../../test/role-fixtures";
import { withAttachments } from "./attachment.repository";
import { withChannelPurges } from "./channel-purge.repository";
import { purgerSql } from "./channel-purge.sql";
import { ChannelManageConflictError } from "./channel.repository";
import { withDatabase } from "./database";

const purgeRooms = new Set<string>();

afterEach(async () => {
  await cleanupPurgeScenario(purgeRooms);
  purgeRooms.clear();
});

it("#498 2-6 AC-8（AC-2・AC-3）: 一部の中身を削除した後は旧版の復元も DB で拒否する", async () => {
  const departmentId = await insertDepartment("[UNIT_TEST]#498 切り戻し部署");
  const admin = await insertUser("testuser_498_rollback_admin", departmentId);
  await makeGlobalAdmin(admin);
  const roomId = await insertManagedChannel("#498 切り戻し確認", {
    departmentId: null,
  });
  purgeRooms.add(roomId);
  const removed = await insertMessage({
    roomId,
    senderId: admin,
    body: "[UNIT_TEST]#498 削除する投稿",
  });
  const remaining = await insertMessage({
    id: ulidAt(1_800_000_000_001),
    roomId,
    senderId: admin,
    body: "[UNIT_TEST]#498 残っている投稿",
  });
  const eventId = await markArchived(roomId, admin);
  await env.DB.prepare(
    `INSERT INTO channel_purges (room_id, request_id, visibility, requested_by, requested_at, guard_room_id, guard_archived_at)
     VALUES (?, ?, 'public', ?, ?, ?, ?)`,
  )
    .bind(roomId, testId("PURG"), admin, ARCHIVED_AT, roomId, ARCHIVED_AT)
    .run();
  await env.DB.prepare("DELETE FROM messages WHERE id = ?").bind(removed).run();

  await expect(
    env.DB.batch([
      env.DB.prepare(
        "UPDATE channels SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE room_id = ? AND deleted_at IS NOT NULL",
      ).bind(roomId),
      env.DB.prepare(
        "UPDATE channel_archive_events SET restored_at = ?, restored_by = ? WHERE id = ?",
      ).bind(ARCHIVED_AT, admin, eventId),
    ]),
  ).rejects.toThrow("FOREIGN KEY constraint failed");

  expect(await managedChannelRow(roomId)).toMatchObject({
    deleted_at: ARCHIVED_AT,
    version: 2,
  });
  expect(await messageIds(roomId)).toEqual([remaining]);
  expect(
    await env.DB.prepare(
      "SELECT restored_at FROM channel_archive_events WHERE id = ?",
    )
      .bind(eventId)
      .first(),
  ).toEqual({ restored_at: null });
});

it("#498 2-6 AC-7（AC-1）: SQL の削除権限は会社の権限の判定と一致する", async () => {
  const dept = await insertDepartment("[UNIT_TEST]#498 権限部署");
  const admin = await insertUser("testuser_498_perm_admin", dept);
  const owner = await insertUser("testuser_498_perm_owner", dept);
  const member = await insertUser("testuser_498_perm_member", dept);
  await makeGlobalAdmin(admin);
  await makeOwner(owner, dept);
  const expectPermission = async (userId: string, allowed: boolean) => {
    const result = await withDatabase(env, (db) =>
      db.get(sql`SELECT ${purgerSql(userId)} AS allowed`),
    );
    const resolved = await canPurgeAs(userId);
    expect(result).toEqual({ allowed: allowed ? 1 : 0 });
    expect(resolved).toBe(allowed);
  };
  await expectPermission(admin, true);
  await expectPermission(owner, false);
  await expectPermission(member, false);
  await expectPermission(testId("MISSING"), false);
  await deactivateUser(admin);
  await expectPermission(admin, false);
});

it("#498 2-6 AC-8（AC-2）: 版と権限の前提がそろったときだけ監査・削除記録・非公開の参加者の写しを作る", async () => {
  const dept = await insertDepartment("[UNIT_TEST]#498 確定部署");
  const admin = await insertUser("testuser_498_mark_admin", dept);
  const member = await insertUser("testuser_498_mark_member", dept);
  await makeGlobalAdmin(admin);
  const roomId = await insertManagedChannel("#498 非公開の確定", {
    departmentId: dept,
    visibility: "private",
    members: [member],
  });
  const publicRoom = await insertManagedChannel("#498 公開の比較", {
    departmentId: dept,
    members: [member],
  });
  purgeRooms.add(roomId);
  purgeRooms.add(publicRoom);
  const input = {
    roomId,
    actorId: admin,
    version: 2,
    reason: "[UNIT_TEST]#498 確定",
    traceId: "test_498_mark",
  };
  const mark = (overrides: Partial<typeof input> = {}) =>
    withChannelPurges(env, (r) => r.markDeleting({ ...input, ...overrides }));

  await expect(mark()).rejects.toBeInstanceOf(ChannelManageConflictError);
  await markArchived(roomId, admin);
  await markArchived(publicRoom, admin);
  await expect(mark({ version: 1 })).rejects.toBeInstanceOf(
    ChannelManageConflictError,
  );
  await expect(mark({ actorId: member })).rejects.toBeInstanceOf(
    ChannelManageConflictError,
  );
  expect(await mark({ roomId: testId("MISSING") })).toBe(false);
  expect(await purgeRecord(roomId)).toBeNull();
  expect(await manageAudits(roomId, "channel.purge")).toEqual([]);

  await insertMessage({ roomId, senderId: member, id: testId("MESSAGE") });
  await insertMessage({
    roomId: publicRoom,
    senderId: member,
    id: testId("MESSAGE"),
  });
  const oldAttachment = await insertAttachmentRow({
    roomId,
    uploaderId: member,
    createdAt: "2020-01-01T00:00:00.000Z",
  });
  await insertAttachmentRow({ roomId: publicRoom, uploaderId: member });
  expect(await attachmentRow(oldAttachment)).not.toBeNull();
  await withAttachments(env, (repository) =>
    repository.deletePendingBefore(ARCHIVED_AT),
  );
  expect(await attachmentRow(oldAttachment)).toBeNull();
  await deactivateUser(member);
  expect(await mark()).toBe(true);
  expect(await mark({ roomId: publicRoom })).toBe(true);
  await expect(mark()).rejects.toBeInstanceOf(ChannelManageConflictError);
  expect(
    await env.DB.prepare(
      "SELECT user_id FROM channel_purge_viewers WHERE room_id = ?",
    )
      .bind(roomId)
      .first(),
  ).toEqual({ user_id: member });
  expect(
    await env.DB.prepare(
      "SELECT user_id FROM channel_purge_viewers WHERE room_id = ?",
    )
      .bind(publicRoom)
      .first(),
  ).toBeNull();
  expect(await managedChannelRow(roomId)).toMatchObject({
    deleted_at: ARCHIVED_AT,
    version: 2,
  });
  expect(await messageIds(roomId)).toHaveLength(1);
  const audits = await manageAudits(roomId, "channel.purge");
  expect(audits).toHaveLength(1);
  expect(JSON.parse(audits[0]?.detail ?? "null")).toMatchObject({
    messages: 1,
    replies: 0,
    attachments: 0,
    reason: input.reason,
  });
});
