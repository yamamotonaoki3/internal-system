// アーカイブしたものの一覧（S-38、EP-2-40）。有効な全社員が使える。
// 認証（app.ts）→ 入力の検証（422）→ 取得（SQL で操作者ごとの範囲を判定）。
// 種類はチャンネルのみ（案件は #151）。復元・削除の認可は各操作のルートで行う。
import { Hono } from "hono";
import { z } from "zod";
import { loadConfig } from "../config";
import { cursorQuerySchema, PAGE_LIMIT } from "../lib/cursor";
import { noStore } from "../lib/security";
import { validate } from "../lib/validation";
import { withChannelAdminService } from "../services/channel-admin.service";
import { adminActorOf } from "./admin-channels";

/** 一覧の種類（OpenAPI の enum と一致させる） */
export const DELETED_ITEM_TYPES = ["channel"] as const;

const listSchema = cursorQuerySchema({ defaultLimit: PAGE_LIMIT.default })
  .extend({ type: z.enum(DELETED_ITEM_TYPES).optional() })
  .strict();

export function adminDeletedItemRoutes() {
  return new Hono<{ Bindings: Env }>().get(
    "/",
    noStore,
    validate("query", listSchema),
    async (c) => {
      const actor = adminActorOf(c);
      const query = c.req.valid("query");
      const page = await withChannelAdminService(c.env, (service) =>
        service.listArchived(actor, {
          limit: query.limit,
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        }),
      );
      if (loadConfig(c.env).channelPurgeEnabled) return c.json(page);
      return c.json({
        ...page,
        items: page.items.map((item) => ({ ...item, canPurge: false })),
      });
    },
  );
}
