import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  lt,
  notExists,
  sql,
} from "drizzle-orm";
import { avatarCleanupQueue, users } from "../../db/schema";
import { auditLogInsert } from "./audit-log.repository";
import { withDatabase, type Database } from "./database";

type AvatarChange = {
  userId: string;
  expected: string | null;
  next: string | null;
};

const currentTime = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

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
      const reservation = db
        .select({ key: avatarCleanupQueue.storageKey })
        .from(avatarCleanupQueue)
        .where(
          and(
            eq(avatarCleanupQueue.storageKey, next ?? ""),
            gt(avatarCleanupQueue.readyAt, currentTime),
          ),
        );
      const update = db
        .update(users)
        .set({ avatarKey: next })
        .where(
          and(
            eq(users.id, userId),
            eq(users.isActive, true),
            sql`${users.avatarKey} IS ${expected}`,
            next === null ? undefined : exists(reservation),
          ),
        );
      // 監査の INSERT は更新できたときだけ1件書く。削除予定も同じ条件で記録する。
      const enqueuePrevious = db.insert(avatarCleanupQueue).select(sql`
        SELECT ${expected}, ${currentTime}, NULL, 0
        WHERE changes() = 1 AND ${expected} IS NOT NULL`);
      const active = db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, userId), sql`${users.avatarKey} = ${next}`));
      const releaseReservation = db
        .delete(avatarCleanupQueue)
        .where(
          and(sql`${avatarCleanupQueue.storageKey} = ${next}`, exists(active)),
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
        enqueuePrevious,
        releaseReservation,
      ]);
      return result.meta.changes === 1;
    },

    async reserveUpload(storageKey: string, readyAt: string): Promise<void> {
      await db.insert(avatarCleanupQueue).values({ storageKey, readyAt });
    },

    async expireUnreferencedUpload(
      userId: string,
      storageKey: string,
    ): Promise<boolean> {
      const reference = db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, userId), eq(users.avatarKey, storageKey)));
      // 参照を読み直す文で予約を失効させ、遅れて届く更新との間に隙間を作らない。
      const result = await db
        .update(avatarCleanupQueue)
        .set({ readyAt: currentTime })
        .where(
          and(
            eq(avatarCleanupQueue.storageKey, storageKey),
            notExists(reference),
          ),
        );
      return result.meta.changes === 1;
    },

    async recordCleanupFailure(
      storageKey: string,
      failedAt: string,
    ): Promise<void> {
      await db
        .update(avatarCleanupQueue)
        .set({
          readyAt: failedAt,
          purgeFailedAt: failedAt,
          attempts: sql`${avatarCleanupQueue.attempts} + 1`,
        })
        .where(eq(avatarCleanupQueue.storageKey, storageKey));
    },

    async listCleanupTargets(before: string, limit: number) {
      return db
        .select({ storageKey: avatarCleanupQueue.storageKey })
        .from(avatarCleanupQueue)
        .where(
          and(
            lt(avatarCleanupQueue.readyAt, before),
            lt(avatarCleanupQueue.readyAt, currentTime),
          ),
        )
        .orderBy(
          asc(avatarCleanupQueue.readyAt),
          asc(avatarCleanupQueue.storageKey),
        )
        .limit(limit);
    },

    async listUntrackedAvatarKeys(keys: string[]): Promise<string[]> {
      if (keys.length === 0) return [];
      // 予約と参照の切り替えをまたいで、同じキーを両方から見落とさない。
      const [references, reservations] = await db.batch([
        db
          .select({ key: users.avatarKey })
          .from(users)
          .where(inArray(users.avatarKey, keys)),
        db
          .select({ key: avatarCleanupQueue.storageKey })
          .from(avatarCleanupQueue)
          .where(inArray(avatarCleanupQueue.storageKey, keys)),
      ]);
      const tracked = new Set(
        [...references, ...reservations].map(({ key }) => key),
      );
      return keys.filter((key) => !tracked.has(key));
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
