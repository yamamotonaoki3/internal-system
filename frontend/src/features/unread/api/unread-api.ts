// API 層：未読の件数と既読の通信はここに書く。共通の apiClient（services/）を使う（C-46）。
import { z } from "zod";
import {
  READ_ALL_MAX_ROOMS,
  UNREAD_COUNT_LIMIT,
} from "../../../../../shared/unread-rules";
import { ULID_PATTERN } from "../../../../../shared/ulid-rules";
import { apiClient } from "../../../services/api-client";

const unreadPageSchema = z.object({
  items: z.array(
    z.object({
      roomId: z.string().min(1),
      count: z.number().int().min(1).max(UNREAD_COUNT_LIMIT),
    }),
  ),
  nextCursor: z.string().nullable(),
});

const summaryIdSchema = z.string().regex(ULID_PATTERN);
const roomSummaryFields = {
  roomId: summaryIdSchema,
  name: z.string().min(1),
  count: z.number().int().min(1).max(UNREAD_COUNT_LIMIT),
  latestMessageId: summaryIdSchema,
  latestMessageAt: z.iso.datetime(),
};

const roomSummarySchema = z.discriminatedUnion("kind", [
  z.object({
    ...roomSummaryFields,
    kind: z.literal("channel"),
    caseId: z.null(),
  }),
  z.object({
    ...roomSummaryFields,
    kind: z.literal("direct"),
    caseId: z.null(),
  }),
  z.object({
    ...roomSummaryFields,
    kind: z.literal("case"),
    caseId: summaryIdSchema,
  }),
]);

const unreadRoomPageSchema = z.object({
  items: z.array(roomSummarySchema),
  nextCursor: z.string().nullable(),
});

export type UnreadRoomSummary = z.infer<typeof roomSummarySchema>;
export type ReadAllRoom = { roomId: string; lastReadMessageId: string };

/** 1ページに調べる部屋の最大数（API の limit の上限） */
const PAGE_LIMIT = 100;
/** 全ページの取得の上限。100部屋 × 20 = 2,000部屋まで。超えたら一部だけの件数を出さず、エラーにする */
const UNREAD_MAX_PAGES = READ_ALL_MAX_ROOMS / PAGE_LIMIT;

/**
 * 1ページの items は limit より少なく、空でも nextCursor がありうる（対象の部屋を limit 件ずつ調べるため）。
 */
async function fetchUnreadItems<Item>(
  path: string,
  schema: z.ZodType<{ items: Item[]; nextCursor: string | null }>,
  overflowMessage: string,
): Promise<Item[]> {
  const items: Item[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < UNREAD_MAX_PAGES; page += 1) {
    const response = await apiClient.get(path, {
      params: { limit: PAGE_LIMIT, cursor },
    });
    const parsed = schema.parse(response.data);
    items.push(...parsed.items);
    if (parsed.nextCursor === null) return items;
    cursor = parsed.nextCursor;
  }
  throw new Error(overflowMessage);
}

/** 部屋の ID で未読の件数を引ける対応表を作る */
export async function fetchUnreadCounts(): Promise<
  ReadonlyMap<string, number>
> {
  const items = await fetchUnreadItems(
    "/me/unread",
    unreadPageSchema,
    "未読の件数のページが多すぎます",
  );
  return new Map(items.map((item) => [item.roomId, item.count]));
}

/** 通知一覧の全ページを取得し、最新の投稿時刻の降順に並べる */
export async function fetchUnreadRoomSummaries(): Promise<UnreadRoomSummary[]> {
  const items = await fetchUnreadItems(
    "/me/unread/rooms",
    unreadRoomPageSchema,
    "未読の部屋のページが多すぎます",
  );
  return items.sort(
    (a, b) =>
      Date.parse(b.latestMessageAt) - Date.parse(a.latestMessageAt) ||
      a.roomId.localeCompare(b.roomId),
  );
}

export async function markAllRoomsRead(
  rooms: readonly ReadAllRoom[],
): Promise<void> {
  await apiClient.post("/me/read-all", { rooms });
}

/** 部屋の既読位置を、指定したメッセージまで進める（サーバーは後戻りさせない） */
export async function markRoomRead(
  roomId: string,
  lastReadMessageId: string,
): Promise<void> {
  await apiClient.put(`/rooms/${encodeURIComponent(roomId)}/read-position`, {
    lastReadMessageId,
  });
}
