// Repository：既読位置と未読数（#237。ADR-0006）。DB へのアクセスはこの層に閉じ込める。
// 未読数は、既読位置（なければ参加の時刻）より後のメッセージを上限つきで数え直す。カウンター・rooms.last_message_id は持たない。
// 1回の取得は SQL 2本（対象の部屋 → 部屋ごとの数）で、部屋の数に比例しない。
import { and, eq } from "drizzle-orm";
import { messages, threadReadPositions } from "../../db/schema";
import { encodeCursor, toPage, type CursorPayload } from "../lib/cursor";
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
import {
  listUnreadTargetRows,
  type UnreadTargetRow,
} from "./unread-targets.sql";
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

function roomCursor(roomId: string): CursorPayload {
  if (!isUlid(roomId)) throw new Error("部屋IDが不正です");
  return { v: roomId, id: roomId };
}

function unreadTarget(row: UnreadTargetRow) {
  return {
    roomId: row.room_id,
    lower: unreadLowerBound({
      lastReadMessageId: row.last_read_message_id,
      joinedAt: row.joined_at,
    }),
  };
}

export function createReadPositionRepository(db: Database) {
  function readTargets(
    userId: string,
    { limit, includeCase }: UnreadOptions,
    cursorRoomId: string | undefined,
  ) {
    return listUnreadTargetRows(db, userId, {
      limit: limit + 1,
      includeCase,
      ...(cursorRoomId === undefined ? {} : { cursorRoomId }),
    });
  }

  /**
   * 対象の部屋を room_id の昇順で limit 件調べ、未読のある部屋だけを返す。
   * カーソルは調べた部屋の最後の room_id。items が空でも次のページがありうる。
   * 対象を選んだ後に閲覧資格を失った部屋は、数える SQL でも除く（#297）。
   */
  async function listUnread(
    userId: string,
    options: UnreadOptions,
  ): Promise<{ items: UnreadRoom[]; nextCursor: string | null }> {
    const rows = await readTargets(userId, options, options.cursor?.id);
    const targets = toPage(rows, options.limit, (row) =>
      roomCursor(row.room_id),
    );
    const items = await listUnreadCountRows(
      db,
      userId,
      targets.items.map(unreadTarget),
    );
    return { items, nextCursor: targets.nextCursor };
  }

  return {
    listUnread,

    async listUnreadRooms(
      userId: string,
      options: UnreadOptions,
    ): Promise<{ items: UnreadRoomSummary[]; nextCursor: string | null }> {
      let cursorRoomId = options.cursor?.id;
      for (;;) {
        const rows = await readTargets(userId, options, cursorRoomId);
        const hasMore = rows.length > options.limit;
        const candidates = rows.slice(0, options.limit).map(unreadTarget);
        const counts = await listUnreadCountRows(db, userId, candidates);
        const byRoom = new Map(
          counts.map(({ roomId, count }) => [roomId, count]),
        );
        const authorized = await listUnreadRoomLabelRows(
          db,
          userId,
          candidates.map((room) => ({
            ...room,
            hasUnread: byRoom.has(room.roomId),
          })),
          options.includeCase,
        );
        const items = authorized.flatMap(({ label }) => {
          if (label === null) return [];
          const count = byRoom.get(label.roomId);
          if (count === undefined) throw new Error("部屋の未読数がありません");
          return [{ ...label, count }];
        });
        if (!hasMore) return { items, nextCursor: null };

        // 名前と同じ読み取りで資格を確かめた部屋だけをページ境界に使う。
        const lastAuthorized = authorized.at(-1);
        if (lastAuthorized !== undefined)
          return {
            items,
            nextCursor: encodeCursor(roomCursor(lastAuthorized.roomId)),
          };

        // ページ内の全件が対象外になった場合は、内部だけで境界を越えて続ける。
        const lastCandidate = candidates.at(-1);
        if (lastCandidate === undefined)
          throw new Error("ページ境界がありません");
        cursorRoomId = lastCandidate.roomId;
      }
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
