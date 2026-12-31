// Controller（ルート）：書き込み中の報告（EP-2-47 PUT /api/channels/:channelId/composing）と人数（EP-2-48 GET /api/channels/:channelId/composers）（#501。C-249）、
// アーカイブ前の呼びかけ（EP-2-49 PUT /api/channels/:channelId/close-call。#501 PR-B2）。
// 入力の形の確認（422）と応答だけを行い、報告の資格・人数を見てよいか・呼びかけてよいかの判定は Service が行う。
// 応答は { tracked }・{ count }・{ calling } だけを組む（誰が・何をは返さない）。
// 認証・送信元の確認（PUT は originCheck）・no-store は app.ts が /api/* に一括で適用する。GET は状態を変えない。
import { Hono, type Context } from "hono";
import { z } from "zod";
import { AppError } from "../lib/app-error";
import { traceIdOf } from "../lib/trace-id";
import { isUlid } from "../lib/ulid";
import { validate } from "../lib/validation";
import { withChannelComposerService } from "../services/channel-composer.service";
import type { ChannelManageActor } from "../services/channel-manage.service";

const idParamSchema = z.object({
  channelId: z.string().refine(isUlid),
});

// tabId は端末がページを開くたびに作る UUID。seq はタブごとに増やす番号（進んだ時だけ採用する）
// UUID は大文字・小文字を区別しないが、保存の主キーは文字列で比べるため、小文字にそろえて同じタブとして扱う
const reportBodySchema = z
  .object({
    tabId: z.uuid().transform((tabId) => tabId.toLowerCase()),
    seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    state: z.enum(["composing", "ended"]),
  })
  .strict();

// waitId は「待つ」を押すたびに端末が作る UUID（待機1回の区切り）。tabId と同じく小文字にそろえて保存する
const closeCallBodySchema = z
  .object({
    waitId: z.uuid().transform((waitId) => waitId.toLowerCase()),
    active: z.boolean(),
  })
  .strict();

function actorOf(c: Context<{ Bindings: Env }>): ChannelManageActor {
  const principal = c.get("principal");
  if (principal === null) {
    throw new AppError("UNAUTHENTICATED", "ログインしてください");
  }
  return { userId: principal.userId, traceId: traceIdOf(c) };
}

export function channelComposerRoutes() {
  return new Hono<{ Bindings: Env }>()
    .put(
      "/:channelId/composing",
      validate("param", idParamSchema),
      validate("json", reportBodySchema),
      async (c) => {
        const actor = actorOf(c);
        const body = c.req.valid("json");
        const { tracked } = await withChannelComposerService(c.env, (service) =>
          service.report(actor, c.req.valid("param").channelId, body),
        );
        return c.json({ tracked });
      },
    )
    .get(
      "/:channelId/composers",
      validate("param", idParamSchema),
      async (c) => {
        const actor = actorOf(c);
        const { count } = await withChannelComposerService(c.env, (service) =>
          service.count(actor, c.req.valid("param").channelId),
        );
        return c.json({ count });
      },
    )
    .put(
      "/:channelId/close-call",
      validate("param", idParamSchema),
      validate("json", closeCallBodySchema),
      async (c) => {
        const actor = actorOf(c);
        const body = c.req.valid("json");
        const { calling } = await withChannelComposerService(c.env, (service) =>
          service.setCloseCall(actor, c.req.valid("param").channelId, body),
        );
        return c.json({ calling });
      },
    );
}
