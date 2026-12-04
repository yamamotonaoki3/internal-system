import {
  AVATAR_CONTENT_TYPES,
  AVATAR_MAX_BYTES,
} from "../../../shared/profile-rules";
import { withAvatars, type AvatarRepository } from "../db/avatar.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { detectImageContentType } from "../lib/attachment-inspection";
import { newAvatarKey } from "../lib/avatar-key";
import { stripExif } from "../lib/exif-strip";
import { createLogger, type Logger } from "../lib/logger/logger";
import { readExactBody } from "../lib/read-exact-body";
import type { CronJob } from "../scheduled";
import { createAppAuthorizer } from "./authorizer";
import { assertRecentReauth } from "./credentials.service";

type AvatarActor = { userId: string; traceId: string };
type AvatarUpload = {
  contentLength: string | undefined;
  body: ReadableStream<Uint8Array> | null;
};
type AvatarStorage = Pick<R2Bucket, "delete"> & {
  put(key: string, bytes: Uint8Array, options: R2PutOptions): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
};

type Authorize = ReturnType<typeof createAppAuthorizer>["authorize"];
const CLEANUP_LIMIT = 100;
const NOT_FOUND = "アバター画像が見つかりません";
const CONFLICT =
  "状態が変わったため、アバター画像を変えられませんでした。読み込み直してからお試しください";

function isAvatarContentType(
  type: string | null | undefined,
): type is (typeof AVATAR_CONTENT_TYPES)[number] {
  return AVATAR_CONTENT_TYPES.some((allowed) => allowed === type);
}

function checkLength(header: string | undefined): number {
  const length =
    header === undefined || !/^\d+$/.test(header) ? NaN : Number(header);
  if (!Number.isSafeInteger(length) || length < 1)
    throw new AppError(
      "VALIDATION_ERROR",
      "ファイルの大きさを確かめてください",
      { fields: ["Content-Length"] },
    );
  if (length > AVATAR_MAX_BYTES)
    throw new AppError("VALIDATION_ERROR", "2MB 以下の画像を選んでください", {
      fields: ["Content-Length"],
    });
  return length;
}

function stripMetadata(
  bytes: Uint8Array,
  type: (typeof AVATAR_CONTENT_TYPES)[number],
): Uint8Array {
  try {
    return stripExif(bytes, type);
  } catch (cause) {
    throw new AppError(
      "VALIDATION_ERROR",
      "画像を読み取れませんでした",
      { fields: ["file"] },
      { cause },
    );
  }
}

async function removeStored(
  storage: Pick<R2Bucket, "delete">,
  key: string,
  logger: Logger,
): Promise<boolean> {
  try {
    await storage.delete(key);
    return true;
  } catch {
    // R2 の例外が保存キーを含む場合があるため、後始末の失敗だけを記録する。
    logger.error("アバター画像の保存物を削除できませんでした");
    return false;
  }
}

export function createAvatarService(
  repository: Pick<
    AvatarRepository,
    | "findOwnAvatarKey"
    | "findActiveAvatarKey"
    | "replaceAvatarKey"
    | "recordCleanupFailure"
  >,
  storage: AvatarStorage,
  {
    authorize,
    now = () => new Date(),
  }: { authorize: Authorize; now?: () => Date },
) {
  async function removeOrQueue(key: string, traceId: string) {
    const logger = createLogger({ traceId });
    if (await removeStored(storage, key, logger)) return;
    try {
      await repository.recordCleanupFailure(key, now().toISOString());
    } catch {
      // 保存先の削除に付随する後始末なので、主の処理の結果は維持する。
      logger.error("アバター画像の削除再試行を記録できませんでした");
    }
  }

  return {
    async upload(actor: AvatarActor, upload: AvatarUpload) {
      await authorize({ userId: actor.userId }, "perm.profile.edit.own", {
        type: "company",
      });
      const length = checkLength(upload.contentLength);
      const bytes = await readExactBody(upload.body, length);
      const type = detectImageContentType(bytes);
      if (!isAvatarContentType(type))
        throw new AppError(
          "VALIDATION_ERROR",
          "JPEG・PNG・WebP の画像を選んでください",
          { fields: ["file"] },
        );
      const cleaned = stripMetadata(bytes, type);
      const { key, version } = newAvatarKey();
      await storage.put(key, cleaned, { httpMetadata: { contentType: type } });
      let oldKey: string | null;
      try {
        oldKey = await repository.findOwnAvatarKey(actor.userId);
        const replaced = await repository.replaceAvatarKey(
          { userId: actor.userId, expected: oldKey, next: key },
          actor,
        );
        if (!replaced) throw new AppError("CONFLICT", CONFLICT);
      } catch (error) {
        await removeOrQueue(key, actor.traceId);
        throw error;
      }
      if (oldKey !== null) await removeOrQueue(oldKey, actor.traceId);
      return { avatarVersion: version };
    },

    async remove(actor: AvatarActor & { reauthenticatedAt: string | null }) {
      await authorize({ userId: actor.userId }, "perm.profile.edit.own", {
        type: "company",
      });
      assertRecentReauth(actor.reauthenticatedAt, now());
      const oldKey = await repository.findOwnAvatarKey(actor.userId);
      if (oldKey === null) return;
      const replaced = await repository.replaceAvatarKey(
        { userId: actor.userId, expected: oldKey, next: null },
        actor,
      );
      if (!replaced) throw new AppError("CONFLICT", CONFLICT);
      await removeOrQueue(oldKey, actor.traceId);
    },

    async download(actor: AvatarActor, targetId: string) {
      await authorize({ userId: actor.userId }, "perm.employee.view", {
        type: "company",
      });
      const key = await repository.findActiveAvatarKey(targetId);
      if (key === null) throw new AppError("NOT_FOUND", NOT_FOUND);
      const image = await storage.get(key);
      if (image === null) {
        createLogger({ traceId: actor.traceId }).error(
          "アバター画像の参照先に保存物がありません",
        );
        throw new AppError("NOT_FOUND", NOT_FOUND);
      }
      const contentType = image.httpMetadata?.contentType;
      if (!isAvatarContentType(contentType))
        throw new Error("保存したアバター画像の形式が不正です");
      return { body: image.body, size: image.size, contentType };
    },
  };
}

export function withAvatarService<T>(
  env: Env,
  actor: AvatarActor,
  run: (service: ReturnType<typeof createAvatarService>) => Promise<T>,
): Promise<T> {
  return withRoleAssignments(env, (roles) =>
    withAvatars(env, (repository) =>
      run(
        createAvatarService(
          repository,
          env.ATTACHMENTS,
          createAppAuthorizer(roles, {
            logger: createLogger({
              traceId: actor.traceId,
              userId: actor.userId,
            }),
          }),
        ),
      ),
    ),
  );
}

/** 添付と同じ毎日の Cron で、前回までに失敗した行を古い順に処理する。 */
export function avatarCleanupJob(): CronJob {
  return {
    cron: "17 18 * * *",
    name: "avatar-cleanup",
    run: (env) =>
      withAvatars(env, async (repository) => {
        const logger = createLogger();
        const before = new Date().toISOString();
        const pending = await repository.listCleanupTargets(
          before,
          CLEANUP_LIMIT,
        );
        let failed = 0;
        for (const { storageKey } of pending) {
          if (await removeStored(env.ATTACHMENTS, storageKey, logger)) {
            await repository.clearCleanupTarget(storageKey);
          } else {
            await repository.recordCleanupFailure(
              storageKey,
              new Date().toISOString(),
            );
            failed += 1;
          }
        }
        logger.info("アバター画像の定期削除を終了しました", {
          processed: pending.length,
          failed,
        });
      }),
  };
}
