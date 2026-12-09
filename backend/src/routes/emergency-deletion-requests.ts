import { Hono, type Context } from "hono";
import { z } from "zod";
import { EMERGENCY_DELETION_STATUSES } from "../../../shared/announcement-rules";
import { AppError } from "../lib/app-error";
import { cursorQuerySchema, PAGE_LIMIT } from "../lib/cursor";
import { noStore } from "../lib/security";
import { traceIdOf } from "../lib/trace-id";
import { isUlid } from "../lib/ulid";
import { validate } from "../lib/validation";
import { withEmergencyDeletionService } from "../services/emergency-deletion.service";
import type { MessageActor } from "../services/message.service";

const dateTime = z.iso.datetime();
const id = z.string().min(1).max(64);
const requestParam = z.object({ requestId: id });
const listQuery = cursorQuerySchema({ defaultLimit: PAGE_LIMIT.default })
  .extend({
    status: z.enum(EMERGENCY_DELETION_STATUSES).default("pending"),
    messageId: z.string().refine(isUlid).optional(),
  })
  .strict()
  .refine(
    ({ cursor }) =>
      cursor === undefined || dateTime.safeParse(cursor.v).success,
    { path: ["cursor"] },
  );

function actorOf(c: Context<{ Bindings: Env }>): MessageActor {
  const principal = c.get("principal");
  if (principal === null)
    throw new AppError("UNAUTHENTICATED", "ログインしてください");
  return {
    userId: principal.userId,
    traceId: traceIdOf(c),
    reauthenticatedAt: principal.reauthenticatedAt,
  };
}

export function emergencyDeletionRequestRoutes() {
  return new Hono<{ Bindings: Env }>()
    .get("/", noStore, validate("query", listQuery), async (c) => {
      const actor = actorOf(c);
      const page = await withEmergencyDeletionService(c.env, actor, (service) =>
        service.list(actor, c.req.valid("query")),
      );
      return c.json(page);
    })
    .post(
      "/:requestId/cancel",
      noStore,
      validate("param", requestParam),
      async (c) => {
        const actor = actorOf(c);
        const result = await withEmergencyDeletionService(
          c.env,
          actor,
          (service) => service.cancel(actor, c.req.valid("param").requestId),
        );
        return c.json(result);
      },
    );
}
