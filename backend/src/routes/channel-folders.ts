import { Hono, type Context } from "hono";
import { z } from "zod";
import { folderNameSchema } from "../../../shared/folder-name-rules";
import { AppError } from "../lib/app-error";
import { cursorQuerySchema, PAGE_LIMIT } from "../lib/cursor";
import { noStore } from "../lib/security";
import { traceIdOf } from "../lib/trace-id";
import { isUlid } from "../lib/ulid";
import { validate } from "../lib/validation";
import {
  withChannelFolderService,
  type ChannelFolderActor,
} from "../services/channel-folder.service";

const idSchema = z.string().refine(isUlid);
const folderParam = z.object({ folderId: idSchema });
const departmentParam = z.object({ departmentId: idSchema });
const itemParam = folderParam.extend({ channelId: idSchema });
const createSchema = z.object({ name: folderNameSchema }).strict();
const renameSchema = createSchema.extend({ version: z.number().int().min(1) });
const moveSchema = z
  .object({
    direction: z.enum(["up", "down"]),
    version: z.number().int().min(1),
  })
  .strict();
const listSchema = cursorQuerySchema({ defaultLimit: PAGE_LIMIT.default })
  .extend({ view: z.enum(["normal", "manage"]).default("normal") })
  .strict();

function actorOf(c: Context<{ Bindings: Env }>): ChannelFolderActor {
  const principal = c.get("principal");
  if (principal === null)
    throw new AppError("UNAUTHENTICATED", "ログインしてください");
  return { userId: principal.userId, traceId: traceIdOf(c) };
}

export function departmentChannelFolderRoutes() {
  return new Hono<{ Bindings: Env }>()
    .use("*", noStore)
    .get(
      "/:departmentId/channel-folders",
      validate("param", departmentParam),
      validate("query", listSchema),
      async (c) => {
        const page = await withChannelFolderService(c.env, (service) =>
          service.list(
            actorOf(c),
            c.req.valid("param").departmentId,
            c.req.valid("query"),
          ),
        );
        return c.json(page);
      },
    )
    .post(
      "/:departmentId/channel-folders",
      validate("param", departmentParam),
      validate("json", createSchema),
      async (c) => {
        const folder = await withChannelFolderService(c.env, (service) =>
          service.create(
            actorOf(c),
            c.req.valid("param").departmentId,
            c.req.valid("json"),
          ),
        );
        return c.json(folder, 201);
      },
    );
}

export function companyChannelFolderRoutes() {
  return new Hono<{ Bindings: Env }>()
    .use("*", noStore)
    .get("/", validate("query", listSchema), async (c) => {
      const page = await withChannelFolderService(c.env, (service) =>
        service.list(actorOf(c), null, c.req.valid("query")),
      );
      return c.json(page);
    })
    .post("/", validate("json", createSchema), async (c) => {
      const folder = await withChannelFolderService(c.env, (service) =>
        service.create(actorOf(c), null, c.req.valid("json")),
      );
      return c.json(folder, 201);
    });
}

export function channelFolderRoutes() {
  return new Hono<{ Bindings: Env }>()
    .use("*", noStore)
    .patch(
      "/:folderId",
      validate("param", folderParam),
      validate("json", renameSchema),
      async (c) => {
        const folder = await withChannelFolderService(c.env, (service) =>
          service.rename(
            actorOf(c),
            c.req.valid("param").folderId,
            c.req.valid("json"),
          ),
        );
        return c.json(folder);
      },
    )
    .delete("/:folderId", validate("param", folderParam), async (c) => {
      await withChannelFolderService(c.env, (service) =>
        service.delete(actorOf(c), c.req.valid("param").folderId),
      );
      return c.body(null, 204);
    })
    .put(
      "/:folderId/channels/:channelId",
      validate("param", itemParam),
      async (c) => {
        const { folderId, channelId } = c.req.valid("param");
        await withChannelFolderService(c.env, (service) =>
          service.putChannel(actorOf(c), folderId, channelId),
        );
        return c.body(null, 204);
      },
    )
    .delete(
      "/:folderId/channels/:channelId",
      validate("param", itemParam),
      async (c) => {
        const { folderId, channelId } = c.req.valid("param");
        await withChannelFolderService(c.env, (service) =>
          service.removeChannel(actorOf(c), folderId, channelId),
        );
        return c.body(null, 204);
      },
    )
    .post(
      "/:folderId/move",
      validate("param", folderParam),
      validate("json", moveSchema),
      async (c) => {
        const moved = await withChannelFolderService(c.env, (service) =>
          service.move(
            actorOf(c),
            c.req.valid("param").folderId,
            c.req.valid("json"),
          ),
        );
        return c.json(moved);
      },
    );
}
