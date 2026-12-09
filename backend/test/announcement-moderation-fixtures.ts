import { env } from "cloudflare:workers";
import { apiRequest } from "./api-request";
import {
  insertDepartmentWithChannels,
  insertMember,
  makeGlobalAdmin,
  makeOwner,
} from "./department-fixtures";
import {
  cleanupMessageModifyScenario,
  insertModifyUser,
} from "./message-modify-fixtures";
import { insertMessage } from "./message-fixtures";
import {
  runAttachmentIndexStatements,
  runIndexStatements,
} from "./search-fixtures";
import { insertAttachmentRow } from "./attachment-fixtures";

export const MODERATION_TEST_BODY = "[UNIT_TEST_480]お知らせの投稿";
export const MODERATION_TEST_REASON = "掲示内容を差し替えるため";
export const CHANGE_REQUEST_TEST_BODY = "[UNIT_TEST_481]お知らせの投稿";
export const CHANGE_REQUEST_TEST_REASON = "掲示期間が終わったため";
export const EMERGENCY_DELETION_TEST_REASON =
  "[UNIT_TEST_482] 掲示内容を確認するため";

export async function seedAnnouncementChangeRequests() {
  const department = await insertDepartmentWithChannels("依頼481A");
  const otherDepartment = await insertDepartmentWithChannels("依頼481B");
  const author = await insertModifyUser("testuser_481_author", department.id);
  const owner = await insertModifyUser("testuser_481_owner", department.id);
  const admin = await insertModifyUser(
    "testuser_481_admin",
    otherDepartment.id,
  );
  const reader = await insertModifyUser(
    "testuser_481_reader",
    otherDepartment.id,
  );
  await makeOwner(owner.userId, department.id);
  await makeGlobalAdmin(admin.userId);
  await insertMember(department.announcementChannelId, author.userId);
  return { department, otherDepartment, author, owner, admin, reader };
}

export async function cleanupAnnouncementChangeRequests() {
  const table = await env.DB.prepare(
    "SELECT 1 FROM sqlite_schema WHERE name = 'message_change_requests' AND type = 'table'",
  ).first();
  const testUsers =
    "SELECT id FROM users WHERE login_id LIKE 'testuser!_481!_%' ESCAPE '!'";
  try {
    await env.DB.batch([
      ...(table === null
        ? []
        : [
            env.DB.prepare(
              `DELETE FROM message_change_requests WHERE requested_by IN (${testUsers})`,
            ),
          ]),
      env.DB.prepare(
        `DELETE FROM announcement_deletions WHERE deleted_by IN (${testUsers})`,
      ),
      env.DB.prepare(
        `DELETE FROM notifications WHERE user_id IN (${testUsers}) AND kind IN ('message_change.edit_requested', 'message_change.delete_requested', 'announcement.message_deleted')`,
      ),
      env.DB.prepare(
        `DELETE FROM audit_logs WHERE actor_id IN (${testUsers}) AND action IN ('message_change_request.edit_requested', 'message_change_request.delete_requested', 'message.edit', 'announcement.message_delete', 'audit_log.view')`,
      ),
    ]);
  } finally {
    await cleanupAnnouncementModeration();
  }
}

export async function seedAnnouncementModeration() {
  const department = await insertDepartmentWithChannels("直接削除480A");
  const otherDepartment = await insertDepartmentWithChannels("直接削除480B");
  const author = await insertModifyUser(
    "testuser_480_author",
    department.id,
    0,
  );
  const admin = await insertModifyUser(
    "testuser_480_admin",
    otherDepartment.id,
    0,
  );
  const owner = await insertModifyUser("testuser_480_owner", department.id, 0);
  const otherOwner = await insertModifyUser(
    "testuser_480_other_owner",
    otherDepartment.id,
    0,
  );
  await makeGlobalAdmin(admin.userId);
  await makeOwner(owner.userId, department.id);
  await makeOwner(otherOwner.userId, otherDepartment.id);
  await insertMember(department.announcementChannelId, author.userId);
  return { department, otherDepartment, author, admin, owner, otherOwner };
}

export function seedModeratedMessage(
  roomId: string,
  senderId: string,
  parentMessageId?: string,
) {
  return insertMessage({
    roomId,
    senderId,
    parentMessageId,
    body: MODERATION_TEST_BODY,
  });
}

export function deleteAnnouncement(
  messageId: string,
  token: string | null,
  body?: unknown,
) {
  return apiRequest("DELETE", `/api/messages/${messageId}`, { token, body });
}

export async function seedModeratedAttachment(
  roomId: string,
  senderId: string,
) {
  const messageId = await seedModeratedMessage(roomId, senderId);
  const attachmentId = await insertAttachmentRow({
    roomId,
    messageId,
    uploaderId: senderId,
  });
  await runIndexStatements(messageId, MODERATION_TEST_BODY);
  await runAttachmentIndexStatements(messageId);
  return { messageId, attachmentId };
}

export async function attachmentDeletion(attachmentId: string) {
  return env.DB.prepare(
    "SELECT deleted_at, deleted_by FROM message_attachments WHERE id = ?",
  )
    .bind(attachmentId)
    .first();
}

export async function moderationSearchDocuments(messageId: string) {
  const { results } = await env.DB.prepare(
    "SELECT kind FROM search_documents WHERE message_id = ? ORDER BY kind",
  )
    .bind(messageId)
    .all<{ kind: string }>();
  return results.map(({ kind }) => kind);
}

export async function directDeleteEffects(messageId: string) {
  const [audits, notifications] = await Promise.all([
    env.DB.prepare(
      "SELECT actor_id, action, target_type, result, detail FROM audit_logs WHERE target_id = ? AND action IN ('announcement.message_delete', 'message.delete')",
    )
      .bind(messageId)
      .all<{ actor_id: string; action: string; detail: string }>(),
    env.DB.prepare(
      "SELECT id, user_id, room_id, message_id, target_id, kind FROM notifications WHERE message_id = ?",
    )
      .bind(messageId)
      .all<{ id: string; target_id: string }>(),
  ]);
  return { audits: audits.results, notifications: notifications.results };
}

export async function deletionRecords(messageId: string) {
  const { results } = await env.DB.prepare(
    "SELECT id, message_id, deleted_by, reason, deleted_at FROM announcement_deletions WHERE message_id = ?",
  )
    .bind(messageId)
    .all<{ id: string; reason: string }>();
  return results;
}

export async function cleanupAnnouncementModeration() {
  const testMessages = "SELECT id FROM messages WHERE body = ?";
  const recordsExist = await env.DB.prepare(
    "SELECT 1 FROM sqlite_schema WHERE name = 'announcement_deletions' AND type = 'table'",
  ).first();
  try {
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_documents WHERE message_id IN (${testMessages}))`,
      ).bind(MODERATION_TEST_BODY),
      env.DB.prepare(
        `DELETE FROM search_documents WHERE message_id IN (${testMessages})`,
      ).bind(MODERATION_TEST_BODY),
      env.DB.prepare(
        `DELETE FROM message_attachments WHERE message_id IN (${testMessages})`,
      ).bind(MODERATION_TEST_BODY),
      env.DB.prepare(
        `DELETE FROM notifications WHERE message_id IN (${testMessages})`,
      ).bind(MODERATION_TEST_BODY),
      env.DB.prepare(
        `DELETE FROM audit_logs WHERE action = 'announcement.message_delete' AND target_id IN (${testMessages})`,
      ).bind(MODERATION_TEST_BODY),
      ...(recordsExist === null
        ? []
        : [
            env.DB.prepare(
              `DELETE FROM announcement_deletions WHERE message_id IN (${testMessages})`,
            ).bind(MODERATION_TEST_BODY),
          ]),
    ]);
  } finally {
    await cleanupMessageModifyScenario();
  }
}
