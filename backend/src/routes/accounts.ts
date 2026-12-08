// Controller（ルート）：アカウントの個別発行・一覧・部署の候補（管理者用。/api/admin/accounts）。
// 処理の順序：認証（app.ts）→ 送信元の確認（app.ts）→ 管理者の認可（403）→ 入力の検証（422）→ 設定の不備（503）→ 保存。
// 認可を入力の検証より先に行い、管理者以外に入力の規則や不備を教えない。認可は Service でも毎回行う。
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
  ACCOUNT_LIST_NO_DEPARTMENT,
  ACCOUNT_LIST_STATES,
  accountDisplayNameSchema,
  accountEmailSchema,
  accountExtensionSchema,
  accountJobTitleSchema,
  accountLegalNameSchema,
  accountLoginIdSchema,
} from "../../../shared/account-rules";
import { searchKeywordSchema } from "../../../shared/search-rules";
import { loadConfig } from "../config";
import { AppError } from "../lib/app-error";
import { cursorQuerySchema, PAGE_LIMIT } from "../lib/cursor";
import { noStore } from "../lib/security";
import { traceIdOf } from "../lib/trace-id";
import { isUlid } from "../lib/ulid";
import { validate } from "../lib/validation";
import {
  withAccountService,
  type AccountLifecycleActor,
} from "../services/account.service";

const listSchema = cursorQuerySchema({
  defaultLimit: PAGE_LIMIT.default,
})
  .extend({
    q: searchKeywordSchema.optional(),
    department: z
      .union([z.string().refine(isUlid), z.literal(ACCOUNT_LIST_NO_DEPARTMENT)])
      .optional(),
    state: z.enum(ACCOUNT_LIST_STATES).default("all"),
  })
  .strict();

const createSchema = z
  .object({
    loginId: accountLoginIdSchema,
    legalName: accountLegalNameSchema,
    displayName: accountDisplayNameSchema,
    email: accountEmailSchema,
    // 会社が発行したメールだと管理者が確認したこと。検証だけに使い、保存しない
    emailConfirmed: z.literal(true),
    departmentId: z.string().refine(isUlid),
    extension: accountExtensionSchema.optional(),
    jobTitle: accountJobTitleSchema.optional(),
  })
  .strict();

const reactivateSchema = z
  .object({ departmentId: z.string().refine(isUlid) })
  .strict();

const transferSchema = z
  .object({ departmentId: z.string().refine(isUlid) })
  .strict();

const infoSchema = z
  .object({
    email: accountEmailSchema.optional(),
    emailConfirmed: z.literal(true).optional(),
    extension: accountExtensionSchema.nullable().optional(),
    jobTitle: accountJobTitleSchema.nullable().optional(),
  })
  .strict()
  .superRefine(({ email, emailConfirmed, extension, jobTitle }, context) => {
    if ((email === undefined) !== (emailConfirmed === undefined)) {
      context.addIssue({
        code: "custom",
        path: ["emailConfirmed"],
        message: "メールの変更と会社発行の確認を合わせて指定してください",
      });
    }
    if (
      email === undefined &&
      extension === undefined &&
      jobTitle === undefined &&
      emailConfirmed === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "変更する項目を指定してください",
      });
    }
  });

function actorOf(c: Context<{ Bindings: Env }>): AccountLifecycleActor {
  const principal = c.get("principal");
  if (principal === null) {
    throw new AppError("UNAUTHENTICATED", "ログインしてください");
  }
  return {
    userId: principal.userId,
    traceId: traceIdOf(c),
    reauthenticatedAt: principal.reauthenticatedAt,
  };
}

// 入力の検証より前に、管理者だけを通す
const requireAccountAdmin = createMiddleware<{ Bindings: Env }>(
  async (c, next) => {
    const actor = actorOf(c);
    await withAccountService(c.env, (service) => service.authorize(actor));
    await next();
  },
);

export function adminAccountRoutes() {
  return (
    new Hono<{ Bindings: Env }>()
      .use("*", requireAccountAdmin)
      .get("/", validate("query", listSchema), async (c) => {
        const actor = actorOf(c);
        const { department, ...filter } = c.req.valid("query");
        const page = await withAccountService(c.env, (service) =>
          service.listAdmin(actor, {
            ...filter,
            departmentId:
              department === ACCOUNT_LIST_NO_DEPARTMENT ? null : department,
          }),
        );
        return c.json(page);
      })
      .get("/department-options", async (c) => {
        const actor = actorOf(c);
        const options = await withAccountService(c.env, (service) =>
          service.departmentOptions(actor),
        );
        return c.json(options);
      })
      // 応答に初期パスワードを含むため、キャッシュさせない
      .post("/", noStore, validate("json", createSchema), async (c) => {
        const actor = actorOf(c);
        const { piiEncryptionKey } = loadConfig(c.env);
        if (piiEncryptionKey === null) {
          throw new AppError(
            "SERVICE_UNAVAILABLE",
            "アカウントの登録は現在使えません。運用担当者に連絡してください",
          );
        }
        // emailConfirmed は検証だけに使い、保存する値には含めない
        const body = c.req.valid("json");
        const input = {
          loginId: body.loginId,
          legalName: body.legalName,
          displayName: body.displayName,
          email: body.email,
          departmentId: body.departmentId,
          extension: body.extension,
          jobTitle: body.jobTitle,
        };
        const created = await withAccountService(c.env, (service) =>
          service.create(actor, input, { piiKey: piiEncryptionKey }),
        );
        return c.json(created, 201);
      })
      .post("/:id/deactivate", async (c) => {
        const actor = actorOf(c);
        const targetId = c.req.param("id");
        await withAccountService(c.env, (service) =>
          service.deactivate(actor, targetId),
        );
        return c.body(null, 204);
      })
      // 応答に一時パスワードを含むため、キャッシュさせない
      .post(
        "/:id/reactivate",
        noStore,
        validate("json", reactivateSchema),
        async (c) => {
          const actor = actorOf(c);
          const targetId = c.req.param("id");
          const { departmentId } = c.req.valid("json");
          const result = await withAccountService(c.env, (service) =>
            service.reactivate(actor, targetId, { departmentId }),
          );
          return c.json(
            { id: result.id, initialPassword: result.initialPassword },
            200,
          );
        },
      )
      .post("/:id/password-reissue", noStore, async (c) => {
        const principal = c.get("principal");
        if (principal === null) {
          throw new AppError("UNAUTHENTICATED", "ログインしてください");
        }
        const actor = { ...actorOf(c), sessionId: principal.sessionId };
        const targetId = c.req.param("id");
        const result = await withAccountService(c.env, (service) =>
          service.reissuePassword(actor, targetId),
        );
        return c.json(
          { id: result.id, initialPassword: result.initialPassword },
          200,
        );
      })
      .post("/:id/transfer", validate("json", transferSchema), async (c) => {
        const actor = actorOf(c);
        const targetId = c.req.param("id");
        const { departmentId } = c.req.valid("json");
        await withAccountService(c.env, (service) =>
          service.transfer(actor, targetId, { departmentId }),
        );
        return c.body(null, 204);
      })
      .patch("/:id", noStore, validate("json", infoSchema), async (c) => {
        const actor = actorOf(c);
        const targetId = c.req.param("id");
        const { email, extension, jobTitle } = c.req.valid("json");
        await withAccountService(c.env, (service) =>
          service.updateInfo(actor, targetId, { email, extension, jobTitle }),
        );
        return c.body(null, 204);
      })
  );
}
