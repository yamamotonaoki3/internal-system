// Repository：既読位置と未読数（#237。ADR-0006）。DB へのアクセスはこの層に閉じ込める。
// 未読数は、既読位置（なければ参加の時刻）より後のメッセージを上限つきで数え直す。カウンター・rooms.last_message_id は持たない。
// 1回の取得は SQL 2本（対象の部屋 → 部屋ごとの数）で、部屋の数に比例しない。
import { and, eq } from "drizzle-orm";
import { messages, threadReadPositions } from "../../db/schema";
import { toPage, type CursorPayload } from "../lib/cursor";
import { isUlid } from "../lib/ulid";
import { unreadLowerBound } from "../lib/unread-bound";
import { withDatabase, type Database } from "./database";
import {
  advanceReadPositionsUpTo,
  type ReadAllRoom,
} from "./read-all-advance.sql";
import { advanceReadPosition } from "./read-position-advance.sql";
import { listUnreadCountRows } from "./unread-counts.sql";
import { advanceThreadReadPosition } from "./thread-read-advance.sql";
import { listUnreadTargetRows } from "./unread-targets.sql";
import {
  listUnreadRoomLabelRows,
  type UnreadRoomLabel,
} from "./unread-room-labels.sql";

export type UnreadRoom = { roomId: string; count: number };
export type { ReadAllRoom };
type UnreadRoomSummary = UnreadRoomLabel & { count: number };
type UnreadOptions = {
  limit: number;
  cursor?: CursorPayload;
  /** perm.case.view を持つか。偽なら案件専用チャンネルを対象にしない */
  includeCase: boolean;
};

export function createReadPositionRepository(db: Database) {
  /**
   * 対象の部屋を room_id の昇順で limit 件調べ、未読のある部屋だけを返す。
   * カーソルは調べた部屋の最後の room_id。items が空でも次のページがありうる。
   * 対象を選んだ後に閲覧資格を失った部屋は、数える SQL でも除く（#297）。
   */
  async function listUnread(
    userId: string,
    options: UnreadOptions,
  ): Promise<{ items: UnreadRoom[]; nextCursor: string | null }> {
    const rows = await listUnreadTargetRows(db, userId, {
      limit: options.limit + 1,
      includeCase: options.includeCase,
      ...(options.cursor === undefined
        ? {}
        : { cursorRoomId: options.cursor.id }),
    });
    const targets = toPage(rows, options.limit, (row) => {
      if (!isUlid(row.room_id)) throw new Error("部屋IDが不正です");
      return { v: row.room_id, id: row.room_id };
    });
    const items = await listUnreadCountRows(
      db,
      userId,
      targets.items.map((row) => ({
        roomId: row.room_id,
        lower: unreadLowerBound({
          lastReadMessageId: row.last_read_message_id,
          joinedAt: row.joined_at,
        }),
      })),
    );
    return { items, nextCursor: targets.nextCursor };
  }

  return {
    listUnread,

    async listUnreadRooms(
      userId: string,
      options: UnreadOptions,
    ): Promise<{ items: UnreadRoomSummary[]; nextCursor: string | null }> {
      const page = await listUnread(userId, options);
      const labels = await listUnreadRoomLabelRows(
        db,
        userId,
        page.items.map((row) => row.roomId),
        options.includeCase,
      );
      const byRoom = new Map(labels.map((label) => [label.roomId, label]));
      const items = page.items.flatMap(({ roomId, count }) => {
        // 件数の取得後に対象から外れた部屋には、名前の取得結果がない。
        const label = byRoom.get(roomId);
        return label === undefined ? [] : [{ ...label, count }];
      });
      return { items, nextCursor: page.nextCursor };
    },

    advanceUpTo(input: {
      userId: string;
      includeCase: boolean;
      rooms: readonly ReadAllRoom[];
      now: string;
    }): Promise<number> {
      return advanceReadPositionsUpTo(db, input);
    },

    /** 既読位置を前に進めた行数（1 か 0）。0 の理由の読み分けは Service */
    advance(input: {
      userId: string;
      roomId: string;
      messageId: string;
      now: string;
    }): Promise<number> {
      return advanceReadPosition(db, input);
    },

    /** スレッドの既読位置を前に進めた行数（1 か 0）。0 の理由の読み分けは Service（#137） */
    advanceThread(input: {
      userId: string;
      parentMessageId: string;
      lastReadMessageId: string;
      now: string;
    }): Promise<number> {
      return advanceThreadReadPosition(db, input);
    },

    /** その返信が、このスレッド（親の返信）のものか（親そのもの・別のスレッド・存在しない ID は false） */
    async replyExistsInThread(
      parentMessageId: string,
      messageId: string,
    ): Promise<boolean> {
      const rows = await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.id, messageId),
            eq(messages.parentMessageId, parentMessageId),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    /** 自分のスレッドの既読位置（なければ null） */
    async threadPosition(
      userId: string,
      parentMessageId: string,
    ): Promise<string | null> {
      const rows = await db
        .select({ id: threadReadPositions.lastReadMessageId })
        .from(threadReadPositions)
        .where(
          and(
            eq(threadReadPositions.userId, userId),
            eq(threadReadPositions.parentMessageId, parentMessageId),
          ),
        )
        .limit(1);
      return rows[0]?.id ?? null;
    },

    async messageExistsInRoom(
      roomId: string,
      messageId: string,
    ): Promise<boolean> {
      const rows = await db
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.roomId, roomId)))
        .limit(1);
      return rows.length > 0;
    },
  };
}

export type ReadPositionRepository = ReturnType<
  typeof createReadPositionRepository
>;

export function withReadPositions<T>(
  env: Env,
  run: (repository: ReadPositionRepository) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createReadPositionRepository(db)));
}
