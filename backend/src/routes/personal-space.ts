import { Hono } from "hono";
import { z } from "zod";
import { folderNameSchema } from "../../../shared/folder-name-rules";
import {
  PERSONAL_TARGET_TYPES,
  PERSONAL_UNFILED,
} from "../../../shared/personal-space-rules";
import { ULID_PATTERN } from "../../../shared/ulid-rules";
import { actorOf } from "../lib/actor";
import { PAGE_LIMIT, cursorQuerySchema } from "../lib/cursor";
import { noStore } from "../lib/security";
import { validate } from "../lib/validation";
import { withPersonalSpaceService } from "../services/personal-space.service";

const id = z.string().regex(ULID_PATTERN);
const personalFolderPath = z.object({ folderId: id });
const personalItemPath = z.object({ itemId: id });
const pageQuery = cursorQuerySchema({
  defaultLimit: PAGE_LIMIT.default,
}).strict();
const listItemsQuery = pageQuery.extend({
  folder: z.union([id, z.literal(PERSONAL_UNFILED)]),
});
const register = z.strictObject({
  targetType: z.enum(PERSONAL_TARGET_TYPES),
  targetId: id,
  folderId: id.nullable().optional(),
});
const move = z.strictObject({ folderId: id.nullable() });
const name = z.strictObject({ name: folderNameSchema });

export function personalItemRoutes() {
  return new Hono<{ Bindings: Env }>()
    .use(noStore)
    .get("/", validate("query", listItemsQuery), async (c) => {
      const actor = actorOf(c);
      return c.json(
        await withPersonalSpaceService(c.env, actor, (service) =>
          service.listItems(actor, c.req.valid("query")),
        ),
      );
    })
    .post("/", validate("json", register), async (c) => {
      const actor = actorOf(c);
      const result = await withPersonalSpaceService(c.env, actor, (service) =>
        service.registerItem(actor, c.req.valid("json")),
      );
      return c.json(result, result.alreadyRegistered ? 200 : 201);
    })
    .patch(
      "/:itemId",
      validate("param", personalItemPath),
      validate("json", move),
      async (c) => {
        const actor = actorOf(c);
        return c.json(
          await withPersonalSpaceService(c.env, actor, (service) =>
            service.moveItem(
              actor,
              c.req.valid("param").itemId,
              c.req.valid("json").folderId,
            ),
          ),
        );
      },
    )
    .delete("/:itemId", validate("param", personalItemPath), async (c) => {
      const actor = actorOf(c);
      await withPersonalSpaceService(c.env, actor, (service) =>
        service.deleteItem(actor, c.req.valid("param").itemId),
      );
      return c.body(null, 204);
    });
}

export function personalFolderRoutes() {
  return new Hono<{ Bindings: Env }>()
    .use(noStore)
    .get("/", validate("query", pageQuery), async (c) => {
      const actor = actorOf(c);
      return c.json(
        await withPersonalSpaceService(c.env, actor, (service) =>
          service.listFolders(actor, c.req.valid("query")),
        ),
      );
    })
    .post("/", validate("json", name), async (c) => {
      const actor = actorOf(c);
      return c.json(
        await withPersonalSpaceService(c.env, actor, (service) =>
          service.createFolder(actor, c.req.valid("json").name),
        ),
        201,
      );
    })
    .patch(
      "/:folderId",
      validate("param", personalFolderPath),
      validate("json", name),
      async (c) => {
        const actor = actorOf(c);
        return c.json(
          await withPersonalSpaceService(c.env, actor, (service) =>
            service.renameFolder(
              actor,
              c.req.valid("param").folderId,
              c.req.valid("json").name,
            ),
          ),
        );
      },
    )
    .delete("/:folderId", validate("param", personalFolderPath), async (c) => {
      const actor = actorOf(c);
      await withPersonalSpaceService(c.env, actor, (service) =>
        service.deleteFolder(actor, c.req.valid("param").folderId),
      );
      return c.body(null, 204);
    });
}
