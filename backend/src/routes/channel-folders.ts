import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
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

/** 対象の解決・認可を先に行い、権限のない人へ入力の規則を返さない。 */
function requireFolderManagement(
  target: "department" | "company" | "folder",
  manageViewOnly = false,
) {
  return createMiddleware<{ Bindings: Env }>(async (c, next) => {
    if (!manageViewOnly || c.req.query("view") === "manage") {
      const actor = actorOf(c);
      await withChannelFolderService(c.env, (service) => {
        if (target === "company")
          return service.assertCanManageScope(actor, null);
        const id = c.req.param(
          target === "department" ? "departmentId" : "folderId",
        );
        if (id === undefined) throw new Error("管理対象のIDがありません");
        return target === "department"
          ? service.assertCanManageScope(actor, id)
          : service.assertCanManageFolder(actor, id);
      });
    }
    await next();
  });
}

export function departmentChannelFolderRoutes() {
  return new Hono<{ Bindings: Env }>()
    .use("*", noStore)
    .get(
      "/:departmentId/channel-folders",
      requireFolderManagement("department", true),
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
      requireFolderManagement("department"),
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
    .get(
      "/",
      requireFolderManagement("company", true),
      validate("query", listSchema),
      async (c) => {
        const page = await withChannelFolderService(c.env, (service) =>
          service.list(actorOf(c), null, c.req.valid("query")),
        );
        return c.json(page);
      },
    )
    .post(
      "/",
      requireFolderManagement("company"),
      validate("json", createSchema),
      async (c) => {
        const folder = await withChannelFolderService(c.env, (service) =>
          service.create(actorOf(c), null, c.req.valid("json")),
        );
        return c.json(folder, 201);
      },
    );
}

export function channelFolderRoutes() {
  return new Hono<{ Bindings: Env }>()
    .use("*", noStore)
    .patch(
      "/:folderId",
      requireFolderManagement("folder"),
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
    .delete(
      "/:folderId",
      requireFolderManagement("folder"),
      validate("param", folderParam),
      async (c) => {
        await withChannelFolderService(c.env, (service) =>
          service.delete(actorOf(c), c.req.valid("param").folderId),
        );
        return c.body(null, 204);
      },
    )
    .put(
      "/:folderId/channels/:channelId",
      requireFolderManagement("folder"),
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
      requireFolderManagement("folder"),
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
      requireFolderManagement("folder"),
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
