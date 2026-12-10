import { sql, type SQL } from "drizzle-orm";
import {
  attachmentStorageOperations,
  messageAttachments,
} from "../../db/schema";
import type { Database } from "./database";

export function reserveAttachmentStorage(
  db: Database,
  input: { storageKey: string; roomId: string },
  onlyWhen: SQL,
) {
  return db
    .insert(attachmentStorageOperations)
    .select(
      sql`
    SELECT ${input.storageKey}, ${input.roomId}, 'uploading', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE ${onlyWhen}
  `,
    )
    .returning({ storageKey: attachmentStorageOperations.storageKey });
}

export function finishAttachmentUpload(db: Database, storageKey: string) {
  return db.delete(attachmentStorageOperations).where(sql`
    ${attachmentStorageOperations.storageKey} = ${storageKey} AND ${attachmentStorageOperations.state} = 'uploading'
    AND EXISTS (SELECT 1 FROM message_attachments WHERE storage_key = ${storageKey})
  `);
}

export function stageFailedAttachmentUpload(db: Database, storageKey: string) {
  return db
    .update(attachmentStorageOperations)
    .set({ state: "cleanup" })
    .where(
      sql`
    ${attachmentStorageOperations.storageKey} = ${storageKey} AND ${attachmentStorageOperations.state} = 'uploading'
    AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE storage_key = ${storageKey})
  `,
    )
    .returning({ storageKey: attachmentStorageOperations.storageKey });
}

export function stagePendingCleanupStatements(
  db: Database,
  boundary: string,
  limit: number,
) {
  const targets = sql`SELECT id FROM message_attachments WHERE message_id IS NULL AND created_at < ${boundary}
    ORDER BY created_at, id LIMIT ${limit}`;
  return [
    db.insert(attachmentStorageOperations).select(sql`
      SELECT storage_key, room_id, 'cleanup', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM message_attachments WHERE id IN (${targets})
    `),
    db
      .delete(messageAttachments)
      .where(sql`${messageAttachments.id} IN (${targets})`)
      .returning({ storageKey: messageAttachments.storageKey }),
  ] as const;
}
