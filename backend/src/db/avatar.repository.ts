import { and, asc, eq, lt, sql } from "drizzle-orm";
import { avatarCleanupQueue, users } from "../../db/schema";
import { auditLogInsert } from "./audit-log.repository";
import { withDatabase, type Database } from "./database";

type AvatarChange = {
  userId: string;
  expected: string | null;
  next: string | null;
};

function createAvatarRepository(db: Database) {
  return {
    async findOwnAvatarKey(userId: string): Promise<string | null> {
      const row = await db
        .select({ key: users.avatarKey })
        .from(users)
        .where(eq(users.id, userId))
        .get();
      return row?.key ?? null;
    },

    async findActiveAvatarKey(userId: string): Promise<string | null> {
      const row = await db
        .select({ key: users.avatarKey })
        .from(users)
        .where(and(eq(users.id, userId), eq(users.isActive, true)))
        .get();
      return row?.key ?? null;
    },

    async replaceAvatarKey(
      { userId, expected, next }: AvatarChange,
      audit: { traceId: string },
    ): Promise<boolean> {
      const update = db
        .update(users)
        .set({ avatarKey: next })
        .where(
          and(
            eq(users.id, userId),
            eq(users.isActive, true),
            sql`${users.avatarKey} IS ${expected}`,
          ),
        );
      const [result] = await db.batch([
        update,
        auditLogInsert(
          db,
          {
            actorId: userId,
            action:
              next === null ? "profile.avatar_delete" : "profile.avatar_change",
            targetType: "user",
            targetId: userId,
            result: "success",
            traceId: audit.traceId,
          },
          { onlyWhen: sql`changes() = 1` },
        ),
      ]);
      return result.meta.changes === 1;
    },

    async recordCleanupFailure(
      storageKey: string,
      failedAt: string,
    ): Promise<void> {
      await db
        .insert(avatarCleanupQueue)
        .values({ storageKey, purgeFailedAt: failedAt })
        .onConflictDoUpdate({
          target: avatarCleanupQueue.storageKey,
          set: {
            purgeFailedAt: failedAt,
            attempts: sql`${avatarCleanupQueue.attempts} + 1`,
          },
        });
    },

    async listCleanupTargets(before: string, limit: number) {
      return db
        .select({ storageKey: avatarCleanupQueue.storageKey })
        .from(avatarCleanupQueue)
        .where(lt(avatarCleanupQueue.purgeFailedAt, before))
        .orderBy(
          asc(avatarCleanupQueue.purgeFailedAt),
          asc(avatarCleanupQueue.storageKey),
        )
        .limit(limit);
    },

    async clearCleanupTarget(storageKey: string): Promise<void> {
      await db
        .delete(avatarCleanupQueue)
        .where(eq(avatarCleanupQueue.storageKey, storageKey));
    },
  };
}

export type AvatarRepository = ReturnType<typeof createAvatarRepository>;

export function withAvatars<T>(
  env: Env,
  run: (repository: AvatarRepository) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createAvatarRepository(db)));
}
