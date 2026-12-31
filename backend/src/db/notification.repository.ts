// Repository：通知（#124）。DB へのアクセスはこの層に閉じ込める。
// 作成（notificationInserts）は文を返すだけで実行しない：業務の db.batch([...]) に入れて、業務の更新と同時に確定・失敗させる。
// 読み取り・既読はすべて「本人宛て」の条件を通す（visibleToRecipient）。他人宛てを取る関数は作らない（R-57）。
// 通知の作成・既読は監査ログに残さない（既定の方針 4）。
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { notifications } from "../../db/schema";
import {
  NOTIFICATION_KIND_DEFINITIONS,
  roomContentKinds,
  type NotificationKind,
  type NotificationKindDefinitions,
} from "../../../shared/notification-kinds";
import { afterCursor, toPage, type CursorPayload } from "../lib/cursor";
import { isUlid, newUlid } from "../lib/ulid";
import { channelDeletedForViewerSql } from "./channel-purge.sql";
import { withDatabase, type Database } from "./database";
import {
  createRoleAssignmentRepository,
  type RoleAssignmentRepository,
} from "./role-assignment.repository";
import { roomViewableBy } from "./room-visibility.sql";

/** 未読数の上限。これを超える分は数えない（画面は「99+」と表示する） */
const UNREAD_COUNT_LIMIT = 100;

export type NotificationInput<K extends string = NotificationKind> = {
  // NoInfer：型引数を省くと既定値（NotificationKind）になり、定義にない種類は型エラーになる
  kind: NoInfer<K>;
  roomId?: string | null;
  messageId?: string | null;
  targetId?: string | null;
};

/** 通知の行ごとの、アーカイブに関わる表示の事実（#143・3-4 AC-5） */
export type NotificationArchiveState = {
  /** channel.archived の行だけ、その回のアーカイブの理由（なければ null）。ほかの種類は null */
  reason: string | null;
  /** 部屋の内容を含まない、チャンネルについての種類の行だけ、そのチャンネルが今アーカイブ中か。ほかの種類は false */
  roomArchived: boolean;
  /** 削除時の公開範囲・参加状況から、宛先本人に削除を知らせてよいか */
  roomDeleted: boolean;
};

// roomArchived / roomDeleted を計算する種類（部屋の内容を含まず、チャンネルについて知らせるもの）
const ROOM_ARCHIVED_KINDS = [
  "channel_request.approved",
  "channel.archived",
  "channel.restored",
  "case.archived",
] as const satisfies readonly NotificationKind[];

export type NotificationItem = {
  id: string;
  kind: string;
  roomId: string | null;
  messageId: string | null;
  targetId: string | null;
  createdAt: string;
  readAt: string | null;
};

/**
 * 宛先ごとに 1 件ずつ通知を作る文を返す（実行しない）。宛先の重複は 1 件にまとめ、0 人なら空配列。
 * 「操作した本人を除く」などの宛先の絞り込みは、呼び出し側の責務（渡された宛先にだけ作る）。
 * kind の型引数の既定値は定義元の種類：本番のコードは、定義にない種類を渡せない。
 */
export function notificationInserts<K extends string = NotificationKind>(
  db: Pick<DrizzleD1Database<Record<string, never>>, "insert">,
  recipientIds: readonly string[],
  input: NotificationInput<K>,
) {
  return [...new Set(recipientIds)].map((userId) =>
    db.insert(notifications).values({
      id: newUlid(),
      userId,
      kind: input.kind,
      roomId: input.roomId ?? null,
      messageId: input.messageId ?? null,
      targetId: input.targetId ?? null,
    }),
  );
}

/**
 * 閲覧できる部屋の条件（部屋の内容を含む通知を、閲覧権限を失った部屋の分だけ除くため。3-1 AC-3）。
 * 規則は room-visibility.sql の roomViewableBy（channel-rules の canViewChannel と同じ規則を SQL で書いたもの。二重定義）。存在しない部屋は見えない。
 *全組の一致は notification.room-visibility.db.test.ts で固定している。
 */
function viewableRoom(recipientId: string): SQL {
  return roomViewableBy(notifications.roomId, recipientId);
}

/**
 * 本人が一覧・未読数・1件既読・すべて既読で扱ってよい通知の条件。四つが同じ条件を通る。
 * 部屋の内容を含む種類（containsRoomContent が true）にだけ部屋の条件（部屋の ID を持ち、その部屋を閲覧できること）を当てる。
 * 含む種類がなければ部屋の条件を付けない（空の IN を作らない。今の本番の定義はこの場合）。
 * 部屋の内容を含まない種類（アーカイブ・復元など、権限を失っても残したい通知）は、部屋の閲覧権限に影響されない。
 * 見られる範囲が別の規則の部屋を足すときは、viewableRoom と未読の対象の部屋（unread-targets.sql.ts）の両方を広げる。
 */
/** 指名通知を作る時点で、宛先本人が有効かつ部屋の実参加者で、本文を閲覧できるかを確かめる。 */
export function eligibleMentionRecipient(
  candidate: SQL,
  roomId: SQL,
  senderId: string,
): SQL {
  return sql`${candidate} <> ${senderId}
    AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${candidate} AND u.is_active = 1)
    AND (EXISTS (
      SELECT 1 FROM channels c JOIN channel_members cm ON cm.channel_id = c.room_id
      WHERE c.room_id = ${roomId} AND cm.user_id = ${candidate} AND c.deleted_at IS NULL)
      OR EXISTS (
        SELECT 1 FROM conversation_members cv
        WHERE cv.conversation_id = ${roomId} AND cv.user_id = ${candidate}))`;
}

export function visibleToRecipient(
  recipientId: string,
  definitions: NotificationKindDefinitions = NOTIFICATION_KIND_DEFINITIONS,
): SQL {
  const own = eq(notifications.userId, recipientId);
  const roomKinds = roomContentKinds(definitions);
  if (roomKinds.length === 0) return own;
  return sql`(${own} and ${or(notInArray(notifications.kind, roomKinds), and(isNotNull(notifications.roomId), viewableRoom(recipientId)))})`;
}

export function createNotificationRepository(
  db: Database,
  deps: { definitions?: NotificationKindDefinitions } = {},
) {
  const definitions = deps.definitions ?? NOTIFICATION_KIND_DEFINITIONS;

  return {
    /** 本人宛ての通知を、新しい順（作成日時・ID の降順）に読む */
    async listForRecipient(
      recipientId: string,
      options: { limit: number; cursor?: CursorPayload },
    ) {
      const conditions: SQL[] = [visibleToRecipient(recipientId, definitions)];
      if (options.cursor !== undefined)
        conditions.push(
          afterCursor(
            { sort: notifications.createdAt, id: notifications.id },
            options.cursor,
            "desc",
          ),
        );
      const rows = await db
        .select({
          id: notifications.id,
          kind: notifications.kind,
          roomId: notifications.roomId,
          messageId: notifications.messageId,
          targetId: notifications.targetId,
          createdAt: notifications.createdAt,
          readAt: notifications.readAt,
        })
        .from(notifications)
        .where(and(...conditions))
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(options.limit + 1);
      return toPage<NotificationItem>(rows, options.limit, (row) => {
        if (!isUlid(row.id)) throw new Error("通知IDが不正です");
        return { v: row.createdAt, id: row.id };
      });
    },

    /** 本人宛てで、一覧と同じ条件（visibleToRecipient）を通る通知を1件読む。なければ null */
    async findForRecipient(
      recipientId: string,
      notificationId: string,
    ): Promise<NotificationItem | null> {
      const rows = await db
        .select({
          id: notifications.id,
          kind: notifications.kind,
          roomId: notifications.roomId,
          messageId: notifications.messageId,
          targetId: notifications.targetId,
          createdAt: notifications.createdAt,
          readAt: notifications.readAt,
        })
        .from(notifications)
        .where(
          and(
            eq(notifications.id, notificationId),
            visibleToRecipient(recipientId, definitions),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },

    /**
     * 本人宛ての通知について、理由と部屋の状態を返す。通知自体は残し、roomDeleted に削除を知らせてよい条件を当てる。
     * 理由はその通知が指すアーカイブの記録（target_id）から読むため、再アーカイブしても古い通知は古い理由のまま
     */
    async archiveStatesFor(
      recipientId: string,
      notificationIds: readonly string[],
    ): Promise<Map<string, NotificationArchiveState>> {
      if (notificationIds.length === 0) return new Map();
      const channelNotice = inArray(notifications.kind, [
        ...ROOM_ARCHIVED_KINDS,
      ]);
      const roomId = sql`${notifications.roomId}`;
      const rows = await db
        .select({
          id: notifications.id,
          reason: sql<string | null>`CASE ${sql`${notifications.kind}`}
            WHEN 'channel.archived'
            THEN (SELECT e.reason FROM channel_archive_events e
              WHERE e.id = ${sql`${notifications.targetId}`} AND e.channel_id = ${sql`${notifications.roomId}`})
            WHEN 'case.archived'
            THEN (SELECT e.reason FROM channel_archive_events e
              WHERE e.id = ${sql`${notifications.targetId}`} AND e.channel_id = ${sql`${notifications.roomId}`})
            WHEN 'announcement.message_deleted'
            THEN (SELECT d.reason FROM announcement_deletions d
              WHERE d.id = ${sql`${notifications.targetId}`} AND d.message_id = ${sql`${notifications.messageId}`})
            END`,
          // 外側の列は入れ子の SQL で渡す（直接書くと表名なしになり、内側の表の同名の列と解釈されうる）
          // 案件の終了・再開の通知（target_id は案件）は、その案件の部屋がいまアーカイブ中のときも真（#151。押しても開かない）
          roomArchived: sql<boolean>`(${channelNotice}
            AND EXISTS (SELECT 1 FROM channels c
              WHERE c.room_id = ${roomId} AND c.deleted_at IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM channel_purges p WHERE p.room_id = c.room_id)))
            OR (${sql`${notifications.kind}`} IN ('case.closed', 'case.reopened')
            AND EXISTS (SELECT 1 FROM cases k JOIN channels c ON c.room_id = k.channel_id
              WHERE k.id = ${sql`${notifications.targetId}`} AND c.deleted_at IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM channel_purges p WHERE p.room_id = c.room_id)))`.mapWith(
            Boolean,
          ),
          roomDeleted:
            sql<boolean>`${channelNotice} AND ${channelDeletedForViewerSql(roomId, recipientId)}`.mapWith(
              Boolean,
            ),
        })
        .from(notifications)
        .where(
          and(
            // ID は JSON の1つの値で渡す（D1 の1文あたりの値の数の上限を、一覧の件数で超えないため）
            sql`${notifications.id} IN (SELECT value FROM json_each(${JSON.stringify(notificationIds)}))`,
            eq(notifications.userId, recipientId),
          ),
        );
      return new Map(rows.map(({ id, ...state }) => [id, state]));
    },

    /** 本人の未読数。UNREAD_COUNT_LIMIT で打ち切る */
    async countUnread(recipientId: string): Promise<number> {
      const rows = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            visibleToRecipient(recipientId, definitions),
            isNull(notifications.readAt),
          ),
        )
        .limit(UNREAD_COUNT_LIMIT);
      return rows.length;
    },

    /**
     * 本人宛ての通知を既読にし、本人宛てとして存在したかを返す。既読済みは read_at を変えず true。
     * 他人宛て・存在しない ID は何も変えず false（呼び出し側が 404 にして、存在を漏らさない）。
     */
    async markRead(
      recipientId: string,
      notificationId: string,
      nowIso: string,
    ): Promise<boolean> {
      const result = await db
        .update(notifications)
        .set({ readAt: sql`coalesce(${notifications.readAt}, ${nowIso})` })
        .where(
          and(
            eq(notifications.id, notificationId),
            visibleToRecipient(recipientId, definitions),
          ),
        )
        .run();
      return result.meta.changes > 0;
    },

    /** 本人の未読を既読にして、その件数を返す。既読の read_at は変えない */
    async markAllRead(recipientId: string, nowIso: string): Promise<number> {
      const result = await db
        .update(notifications)
        .set({ readAt: nowIso })
        .where(
          and(
            visibleToRecipient(recipientId, definitions),
            isNull(notifications.readAt),
          ),
        )
        .run();
      return result.meta.changes;
    },
  };
}

export type NotificationRepository = ReturnType<
  typeof createNotificationRepository
>;

export function withNotifications<T>(
  env: Env,
  run: (
    repository: NotificationRepository,
    roles: RoleAssignmentRepository,
  ) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) =>
    run(createNotificationRepository(db), createRoleAssignmentRepository(db)),
  );
}
