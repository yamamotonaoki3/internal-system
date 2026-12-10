import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  attachmentRow,
  insertAttachmentRow,
} from "../../test/attachment-fixtures";
import {
  insertManagedChannel,
  managedChannelRow,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  completionRecipients,
  markPurging,
  purgeRecord,
} from "../../test/channel-purge-fixtures";
import { makeGlobalAdmin } from "../../test/department-fixtures";
import { insertMessage, messageIds } from "../../test/message-fixtures";
import { insertDepartment, insertUser, testId } from "../../test/role-fixtures";
import {
  cleanupSearchIndex,
  indexCountsOf,
  runIndexStatements,
} from "../../test/search-fixtures";
import { withChannelPurges } from "./channel-purge.repository";

let actorId: string;
let roomId: string;
const rooms = new Set<string>();
let folderId: string | undefined;
const acquire = () =>
  withChannelPurges(env, (repository) =>
    repository.acquireLease(roomId, 60_000),
  );
const finalize = (token: string) =>
  withChannelPurges(env, (repository) => repository.finalize(roomId, token));

beforeEach(async () => {
  const departmentId = await insertDepartment("[UNIT_TEST]#498 塊の削除の部署");
  actorId = await insertUser("testuser_498_chunks", departmentId);
  await makeGlobalAdmin(actorId);
  roomId = await insertManagedChannel("#498 塊の削除", {
    departmentId: null,
    members: [actorId],
  });
  rooms.add(roomId);
  await markArchived(roomId, actorId);
  await markPurging(roomId, actorId);
});

afterEach(async () => {
  try {
    await cleanupSearchIndex();
    for (const id of rooms) {
      await env.DB.prepare(
        "DELETE FROM message_mentions WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)",
      )
        .bind(id)
        .run();
    }
  } finally {
    if (folderId !== undefined) {
      await env.DB.batch([
        env.DB.prepare(
          "DELETE FROM channel_folder_items WHERE folder_id = ?",
        ).bind(folderId),
        env.DB.prepare("DELETE FROM channel_folders WHERE id = ?").bind(
          folderId,
        ),
      ]);
      folderId = undefined;
    }
    await cleanupPurgeScenario(rooms);
    rooms.clear();
  }
});

async function seedContents(id: string) {
  const body = "[UNIT_TEST]#498 部屋ごとの削除を確認する投稿";
  const parent = await insertMessage({
    roomId: id,
    senderId: actorId,
    body,
    id: testId("MESSAGE"),
  });
  const reply = await insertMessage({
    roomId: id,
    senderId: actorId,
    body,
    id: testId("REPLY"),
    parentMessageId: parent,
  });
  await runIndexStatements(parent, body);
  const pending = await insertAttachmentRow({
    roomId: id,
    uploaderId: actorId,
  });
  const attachment = await insertAttachmentRow({
    roomId: id,
    uploaderId: actorId,
    messageId: reply,
  });
  const storageKey = `attachments/test_498_cleanup_${id}`;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO message_reactions (message_id, user_id, kind, value) VALUES (?, ?, 'emoji', '👍')",
    ).bind(reply, actorId),
    env.DB.prepare(
      "INSERT INTO message_mentions (message_id, user_id, start, end) VALUES (?, ?, 0, 1)",
    ).bind(reply, actorId),
    env.DB.prepare(
      "INSERT INTO read_positions (user_id, room_id, last_read_message_id) VALUES (?, ?, ?)",
    ).bind(actorId, id, parent),
    env.DB.prepare(
      "INSERT INTO thread_read_positions (user_id, parent_message_id, last_read_message_id) VALUES (?, ?, ?)",
    ).bind(actorId, parent, reply),
    env.DB.prepare(
      "INSERT INTO attachment_storage_operations (storage_key, room_id, state, created_at) VALUES (?, ?, 'cleanup', '2020-01-01T00:00:00.000Z')",
    ).bind(storageKey, id),
  ]);
  return { parent, reply, pending, attachment, storageKey };
}

async function relatedCounts(
  id: string,
  content: Awaited<ReturnType<typeof seedContents>>,
) {
  const counts = await env.DB.prepare(
    `SELECT
    (SELECT count(*) FROM message_reactions WHERE message_id = ?1) AS reactions,
    (SELECT count(*) FROM message_mentions WHERE message_id = ?1) AS mentions,
    (SELECT count(*) FROM thread_read_positions WHERE parent_message_id = ?2) AS threadReads,
    (SELECT count(*) FROM read_positions WHERE room_id = ?3) AS roomReads,
    (SELECT count(*) FROM channel_members WHERE channel_id = ?3) AS members,
    (SELECT count(*) FROM channel_folder_items WHERE channel_id = ?3) AS folderItems,
    (SELECT count(*) FROM attachment_storage_operations WHERE room_id = ?3) AS storageOperations,
    (SELECT count(*) FROM channel_archive_events WHERE channel_id = ?3) AS archives,
    (SELECT count(*) FROM rooms WHERE id = ?3) AS rooms`,
  )
    .bind(content.reply, content.parent, id)
    .first();
  return counts;
}

it("#498 2-6 AC-7（レビュー7）: 塊の削除と完了のバッチで別の部屋の行を保持する", async () => {
  const otherRoom = await insertManagedChannel("#498 残す部屋", {
    departmentId: null,
    members: [actorId],
  });
  rooms.add(otherRoom);
  await markArchived(otherRoom, actorId);
  folderId = testId("FOLDER");
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO channel_folders (id, name, name_key, sort_order, created_by) VALUES (?, 'テスト498', 'テスト498', 1, ?)",
    ).bind(folderId, actorId),
    env.DB.prepare(
      "INSERT INTO channel_folder_items (channel_id, folder_id) VALUES (?, ?), (?, ?)",
    ).bind(roomId, folderId, otherRoom, folderId),
  ]);
  const target = await seedContents(roomId);
  const other = await seedContents(otherRoom);
  const token = await acquire();
  if (token === null) throw new Error("テストのリースが取得できません");
  await withChannelPurges(env, async (repository) => {
    const targetIndexes = await repository.nextIndexIds(roomId, 2);
    const otherIndexes = await repository.nextIndexIds(otherRoom, 2);
    expect(targetIndexes).toHaveLength(1);
    expect(otherIndexes).toHaveLength(1);
    expect(
      await repository.deleteIndexChunk(roomId, token, [
        ...targetIndexes,
        ...otherIndexes,
      ]),
    ).toBe(true);
    expect(
      await repository.deletePendingAttachments(roomId, token, [
        target.pending,
        other.pending,
      ]),
    ).toBe(true);
    expect(
      await repository.deleteMessageChunk(
        roomId,
        token,
        [target.reply, other.reply],
        [target.attachment, other.attachment],
      ),
    ).toBe(true);
    expect(
      await repository.deleteMessageChunk(
        roomId,
        token,
        [target.parent, other.parent],
        [],
      ),
    ).toBe(true);
    expect(
      await repository.deleteStorageCleanup(roomId, token, [
        target.storageKey,
        other.storageKey,
      ]),
    ).toBe(true);
  });
  expect(await finalize(token)).toBe(true);
  expect(await relatedCounts(roomId, target)).toEqual({
    reactions: 0,
    mentions: 0,
    threadReads: 0,
    roomReads: 0,
    members: 0,
    folderItems: 0,
    storageOperations: 0,
    archives: 0,
    rooms: 0,
  });
  expect(await relatedCounts(otherRoom, other)).toEqual({
    reactions: 1,
    mentions: 1,
    threadReads: 1,
    roomReads: 1,
    members: 1,
    folderItems: 1,
    storageOperations: 1,
    archives: 1,
    rooms: 1,
  });
  expect(await managedChannelRow(otherRoom)).not.toBeNull();
  expect(await messageIds(otherRoom)).toEqual(
    [other.parent, other.reply].sort(),
  );
  expect(await indexCountsOf(other.parent)).toEqual({ documents: 1, fts: 1 });
  expect(await attachmentRow(other.pending)).not.toBeNull();
  expect(await attachmentRow(other.attachment)).not.toBeNull();
  expect(await completionRecipients(otherRoom)).toEqual([]);
});

it("#498 2-6 AC-8（AC-2）: 最後の前提が崩れたら参加・アーカイブ記録・通知・完了時刻は変わらない", async () => {
  const token = await acquire();
  if (token === null) throw new Error("テストのリースが取得できません");
  // 古い復元と同時だった場合に相当する、不整合な削除記録をテスト用の DB に作る。
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE channel_purges SET guard_room_id = NULL, guard_archived_at = NULL WHERE room_id = ?",
    ).bind(roomId),
    env.DB.prepare(
      "UPDATE channels SET deleted_at = NULL WHERE room_id = ?",
    ).bind(roomId),
  ]);
  await expect(finalize(token)).rejects.toThrow();
  expect(
    await env.DB.prepare(
      "SELECT user_id FROM channel_members WHERE channel_id = ?",
    )
      .bind(roomId)
      .first(),
  ).toEqual({ user_id: actorId });
  expect(
    await env.DB.prepare(
      "SELECT channel_id FROM channel_archive_events WHERE channel_id = ?",
    )
      .bind(roomId)
      .first(),
  ).toEqual({ channel_id: roomId });
  expect(await purgeRecord(roomId)).toMatchObject({ completed_at: null });
  expect(await completionRecipients(roomId)).toEqual([]);
});

it("#498 2-6 AC-8（AC-2）: 期限切れの実行は新しいリースを解放できず、塊も完了も書けない", async () => {
  const id = await insertMessage({
    roomId,
    senderId: actorId,
    id: testId("MESSAGE"),
    body: "[UNIT_TEST]#498 リースの確認",
  });
  const earlier = await acquire();
  if (earlier === null) throw new Error("最初のリースが取得できません");
  expect(await acquire()).toBeNull();
  await env.DB.prepare(
    "UPDATE channel_purges SET lease_until = '2000-01-01T00:00:00.000Z' WHERE room_id = ?",
  )
    .bind(roomId)
    .run();
  const later = await acquire();
  if (later === null) throw new Error("次のリースが取得できません");
  expect(later).not.toBe(earlier);
  await withChannelPurges(env, (repository) =>
    repository.releaseLease(roomId, earlier),
  );
  expect(await acquire()).toBeNull();
  expect(
    await withChannelPurges(env, (repository) =>
      repository.deleteMessageChunk(roomId, earlier, [id], []),
    ),
  ).toBe(false);
  expect(await finalize(earlier)).toBe(false);
  expect(await messageIds(roomId)).toEqual([id]);
  expect(await completionRecipients(roomId)).toEqual([]);
  expect(
    await withChannelPurges(env, (repository) =>
      repository.deleteMessageChunk(roomId, later, [id], []),
    ),
  ).toBe(true);
  expect(await finalize(later)).toBe(true);
  expect(await finalize(later)).toBe(false);
  expect(await acquire()).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([actorId]);
});

it("#498 2-6 AC-8（AC-2）: 削除を完了した後にだけ同じ名前を再利用できる", async () => {
  const createWithSameName = () =>
    insertManagedChannel("#498 塊の削除", { departmentId: null });
  await expect(createWithSameName()).rejects.toThrow(
    "UNIQUE constraint failed",
  );
  const token = await acquire();
  if (token === null) throw new Error("テストのリースを取得できません");
  expect(await finalize(token)).toBe(true);
  const replacement = await createWithSameName();
  rooms.add(replacement);
  expect(await managedChannelRow(replacement)).toMatchObject({
    name: "[UNIT_TEST]#498 塊の削除",
    deleted_at: null,
  });
  expect(await managedChannelRow(roomId)).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([actorId]);
});
