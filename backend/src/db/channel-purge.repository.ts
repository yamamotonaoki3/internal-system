import { sql } from "drizzle-orm";
import { z } from "zod";
import { channelPurges, users } from "../../db/schema";
import { newUlid } from "../lib/ulid";
import {
  assertPurgeLease,
  attachmentsOfSql,
  channelPurgingSql,
  deleteMessageStatements,
  deletePendingAttachmentsStatement,
  deletePurgeStorageStatement,
  nextMessageChunkSql,
  nextPendingAttachmentsSql,
  ownsLeaseSql,
  purgeFinalStatements,
  purgeMarkStatements,
  withLeaseSql,
  type PurgeMarkInput,
} from "./channel-purge.sql";
import { translateManageError } from "./channel.repository";
import { withDatabase, type Database } from "./database";
import {
  nextRoomIndexIdsSql,
  removeIndexDocumentsStatements,
} from "./search-index.sql";

const decisionRowSchema = z.object({
  purpose: z.enum([
    "normal",
    "case",
    "department",
    "announcement",
    "company_general",
  ]),
  version: z.number().int(),
  deletedAt: z.string().nullable(),
  purging: z
    .union([z.literal(0), z.literal(1)])
    .transform((value) => value === 1),
});
const messageIdsSchema = z.array(z.object({ id: z.string() }));
const attachmentRowsSchema = z.array(
  z.object({ id: z.string(), storageKey: z.string() }),
);
const dbNow = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

export function createChannelPurgeRepository(db: Database) {
  return {
    async findForPurge(roomId: string) {
      const row =
        await db.get(sql`SELECT c.purpose, c.deleted_at AS deletedAt, c.version,
        ${channelPurgingSql(sql`c.room_id`)} AS purging FROM channels c WHERE c.room_id = ${roomId}`);
      return row === undefined ? null : decisionRowSchema.parse(row);
    },

    async isUserActive(userId: string) {
      const row = await db
        .select({ active: users.isActive })
        .from(users)
        .where(sql`${users.id} = ${userId}`)
        .get();
      return row?.active === true;
    },

    async markDeleting(input: PurgeMarkInput) {
      try {
        const [, , inserted] = await db.batch([
          ...purgeMarkStatements(db, input),
        ]);
        return inserted.length === 1;
      } catch (error) {
        throw translateManageError(error);
      }
    },

    async acquireLease(roomId: string, leaseMs: number) {
      const token = newUlid();
      const duration = `+${leaseMs / 1000} seconds`;
      const row = await db
        .update(channelPurges)
        .set({
          leaseToken: token,
          leaseUntil: sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ${duration})`,
          lastAttemptedAt: dbNow,
        })
        .where(
          sql`${channelPurges.roomId} = ${roomId} AND ${channelPurges.completedAt} IS NULL
        AND (${channelPurges.leaseUntil} IS NULL OR ${channelPurges.leaseUntil} <= ${dbNow})`,
        )
        .returning({ roomId: channelPurges.roomId })
        .get();
      return row ? token : null;
    },

    async releaseLease(roomId: string, token: string) {
      await db
        .update(channelPurges)
        .set({ leaseUntil: null, leaseToken: null })
        .where(ownsLeaseSql(roomId, token));
    },

    async listUnfinished(limit: number) {
      const rows = await db
        .select({ roomId: channelPurges.roomId })
        .from(channelPurges)
        .where(
          sql`${channelPurges.completedAt} IS NULL AND (${channelPurges.leaseUntil} IS NULL OR ${channelPurges.leaseUntil} <= ${dbNow})`,
        )
        .orderBy(
          channelPurges.lastAttemptedAt,
          channelPurges.requestedAt,
          channelPurges.roomId,
        )
        .limit(limit);
      return rows.map(({ roomId }) => roomId);
    },

    async nextIndexIds(roomId: string, limit: number) {
      return z
        .array(z.object({ id: z.number().int() }))
        .parse(await db.all(nextRoomIndexIdsSql(roomId, limit)))
        .map(({ id }) => id);
    },

    async deleteIndexChunk(roomId: string, token: string, ids: number[]) {
      const [owned] = await db.batch([
        assertPurgeLease(db, roomId, token),
        ...removeIndexDocumentsStatements(
          db,
          roomId,
          ids,
          withLeaseSql(roomId, token),
        ),
      ]);
      return owned.length === 1;
    },

    async nextPendingAttachments(roomId: string, limit: number) {
      return attachmentRowsSchema.parse(
        await db.all(nextPendingAttachmentsSql(roomId, limit)),
      );
    },

    async deletePendingAttachments(
      roomId: string,
      token: string,
      ids: string[],
    ) {
      const [owned] = await db.batch([
        assertPurgeLease(db, roomId, token),
        deletePendingAttachmentsStatement(db, roomId, token, ids),
      ]);
      return owned.length === 1;
    },

    async nextMessageChunk(roomId: string, replies: boolean, limit: number) {
      return messageIdsSchema
        .parse(await db.all(nextMessageChunkSql(roomId, replies, limit)))
        .map(({ id }) => id);
    },

    async attachmentsOf(roomId: string, ids: string[]) {
      return attachmentRowsSchema.parse(
        await db.all(attachmentsOfSql(roomId, ids)),
      );
    },

    async deleteMessageChunk(
      roomId: string,
      token: string,
      ids: string[],
      attachmentIds: string[],
    ) {
      const [owned] = await db.batch([
        assertPurgeLease(db, roomId, token),
        ...deleteMessageStatements(db, roomId, token, ids, attachmentIds),
      ]);
      return owned.length === 1;
    },

    async nextStorageCleanup(roomId: string, limit: number) {
      const rows =
        await db.all(sql`SELECT storage_key AS storageKey FROM attachment_storage_operations
        WHERE room_id = ${roomId} AND state = 'cleanup' ORDER BY storage_key LIMIT ${limit}`);
      return z
        .array(z.object({ storageKey: z.string() }))
        .parse(rows)
        .map(({ storageKey }) => storageKey);
    },

    async countStorageOperations(roomId: string) {
      const row = await db.get(
        sql`SELECT COUNT(*) AS remaining FROM attachment_storage_operations WHERE room_id = ${roomId}`,
      );
      return z.object({ remaining: z.number().int().nonnegative() }).parse(row)
        .remaining;
    },

    async deleteStorageCleanup(roomId: string, token: string, keys: string[]) {
      const [owned] = await db.batch([
        assertPurgeLease(db, roomId, token),
        deletePurgeStorageStatement(db, roomId, token, keys),
      ]);
      return owned.length === 1;
    },

    async finalize(roomId: string, token: string) {
      const results = await db.batch([
        ...purgeFinalStatements(db, roomId, token),
      ]);
      return results[8].length === 1;
    },
  };
}

export type ChannelPurgeRepository = ReturnType<
  typeof createChannelPurgeRepository
>;

export function withChannelPurges<T>(
  env: Env,
  run: (repository: ChannelPurgeRepository) => Promise<T>,
) {
  return withDatabase(env, (db) => run(createChannelPurgeRepository(db)));
}
