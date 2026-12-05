// Controller（ルート）：自分の部屋ごとの未読数・通知一覧の部屋の行・一括既読。
// 入力の形の確認（422）と応答だけを行う。利用者は常にセッションの本人で、他人の ID を受け取らない。
// 認証と送信元の確認（originCheck）は app.ts が /api/* に一括で適用する。GET は状態を変えない。
import { Hono } from "hono";
import { z } from "zod";
import { READ_ALL_MAX_ROOMS } from "../../../shared/unread-rules";
import { actorOf } from "../lib/actor";
import { cursorQuerySchema, PAGE_LIMIT } from "../lib/cursor";
import { noStore } from "../lib/security";
import { isUlid } from "../lib/ulid";
import { validate } from "../lib/validation";
import { withUnreadService } from "../services/unread.service";

// 余分なクエリ（roomId・userId など）は受け付けない（他人の未読を指定できるように見せない）
const listQuerySchema = cursorQuerySchema({
  defaultLimit: PAGE_LIMIT.default,
}).strict();

const readAllSchema = z.strictObject({
  rooms: z
    .array(
      z.strictObject({
        roomId: z.string().refine(isUlid),
        lastReadMessageId: z.string().refine(isUlid),
      }),
    )
    .min(1)
    .max(READ_ALL_MAX_ROOMS)
    .refine(
      (rooms) =>
        new Set(rooms.map((room) => room.roomId)).size === rooms.length,
    ),
});

export function unreadRoutes() {
  return new Hono<{ Bindings: Env }>()
    .get("/", noStore, validate("query", listQuerySchema), async (c) => {
      const actor = actorOf(c);
      const { limit, cursor } = c.req.valid("query");
      const page = await withUnreadService(c.env, actor, (service) =>
        service.list(
          actor,
          cursor === undefined ? { limit } : { limit, cursor },
        ),
      );
      return c.json(page);
    })
    .get("/rooms", noStore, validate("query", listQuerySchema), async (c) => {
      const actor = actorOf(c);
      const { limit, cursor } = c.req.valid("query");
      const page = await withUnreadService(c.env, actor, (service) =>
        service.listRoomSummaries(
          actor,
          cursor === undefined ? { limit } : { limit, cursor },
        ),
      );
      return c.json(page);
    });
}

export function readAllRoutes() {
  return new Hono<{ Bindings: Env }>().post(
    "/",
    noStore,
    validate("json", readAllSchema),
    async (c) => {
      const actor = actorOf(c);
      const { rooms } = c.req.valid("json");
      await withUnreadService(c.env, actor, (service) =>
        service.markAllRead(actor, rooms),
      );
      return c.body(null, 204);
    },
  );
}
