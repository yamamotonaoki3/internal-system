import {
  AVATAR_CONTENT_TYPES,
  AVATAR_MAX_BYTES,
} from "../../../shared/profile-rules";
import { withAvatars, type AvatarRepository } from "../db/avatar.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { detectImageContentType } from "../lib/attachment-inspection";
import { AVATAR_KEY_PREFIX, newAvatarKey } from "../lib/avatar-key";
import { stripExif } from "../lib/exif-strip";
import { createLogger, type Logger } from "../lib/logger/logger";
import { readExactBody } from "../lib/read-exact-body";
import { ulidTimePrefix } from "../lib/ulid";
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
const SWEEP_CURSOR_KEY = "maintenance/avatar-cleanup-cursor";
type SweepCursor = { cursor: string; beforeKey: string };
const UPLOAD_RESERVATION_MS = 24 * 60 * 60 * 1000;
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
    return stripExif(bytes, type, { requireStructure: true });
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
  key: string | string[],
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

async function sweepUntrackedAvatars(
  storage: R2Bucket,
  repository: Pick<AvatarRepository, "listUntrackedAvatarKeys">,
  logger: Logger,
) {
  const saved = await storage.get(SWEEP_CURSOR_KEY);
  const checkpoint = await saved?.json<SweepCursor>();
  const cursor = checkpoint?.cursor;
  // 一巡の範囲を固定し、新しい画像が増え続けても先頭に戻れるようにする。
  const beforeKey =
    checkpoint?.beforeKey ?? AVATAR_KEY_PREFIX + ulidTimePrefix(Date.now());
  const page = await storage.list({
    prefix: AVATAR_KEY_PREFIX,
    limit: CLEANUP_LIMIT,
    ...(cursor === undefined ? {} : { cursor }),
  });
  const candidates = page.objects
    .map(({ key }) => key)
    .filter((key) => key < beforeKey);
  const keys = await repository.listUntrackedAvatarKeys(candidates);
  // 書き込み前に予約を作るため、この時点で参照も行もない既存のキーは確定できない。
  const deleted =
    keys.length === 0 || (await removeStored(storage, keys, logger));
  if (page.truncated && candidates.length === page.objects.length) {
    await storage.put(
      SWEEP_CURSOR_KEY,
      JSON.stringify({ cursor: page.cursor, beforeKey }),
    );
  } else if (saved !== null) await storage.delete(SWEEP_CURSOR_KEY);
  return {
    swept: candidates.length,
    untrackedDeleted: deleted ? keys.length : 0,
  };
}

export function createAvatarService(
  repository: Pick<
    AvatarRepository,
    | "findOwnAvatarKey"
    | "findActiveAvatarKey"
    | "replaceAvatarKey"
    | "reserveUpload"
    | "expireUnreferencedUpload"
    | "clearCleanupTarget"
    | "recordCleanupFailure"
  >,
  storage: AvatarStorage,
  {
    authorize,
    now = () => new Date(),
  }: { authorize: Authorize; now?: () => Date },
) {
  async function finishCleanup(key: string, traceId: string) {
    const logger = createLogger({ traceId });
    try {
      if (await removeStored(storage, key, logger)) {
        await repository.clearCleanupTarget(key);
      } else {
        await repository.recordCleanupFailure(key, now().toISOString());
      }
    } catch {
      // 予定は先に確定済みなので、次回の Cron で同じキーを再処理できる。
      logger.error("アバター画像の削除再試行を記録できませんでした");
    }
  }

  async function cleanFailedUpload(key: string, actor: AvatarActor) {
    try {
      if (!(await repository.expireUnreferencedUpload(actor.userId, key)))
        return;
    } catch {
      createLogger({ traceId: actor.traceId }).error(
        "アバター画像の更新結果を確認できませんでした",
      );
      return;
    }
    await finishCleanup(key, actor.traceId);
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
      // 保存と参照の確定の間で処理が途切れても、候補を回収できるよう先に記録する。
      const readyAt = new Date(now().getTime() + UPLOAD_RESERVATION_MS);
      await repository.reserveUpload(key, readyAt.toISOString());
      // R2 の応答が失われた場合も、候補を残して後で実体を確認できる。
      await storage.put(key, cleaned, {
        httpMetadata: { contentType: type },
      });
      let oldKey: string | null;
      try {
        oldKey = await repository.findOwnAvatarKey(actor.userId);
        const replaced = await repository.replaceAvatarKey(
          { userId: actor.userId, expected: oldKey, next: key },
          actor,
        );
        if (!replaced) throw new AppError("CONFLICT", CONFLICT);
      } catch (error) {
        await cleanFailedUpload(key, actor);
        throw error;
      }
      if (oldKey !== null) await finishCleanup(oldKey, actor.traceId);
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
      await finishCleanup(oldKey, actor.traceId);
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

/** 毎日の Cron で期限を迎えた削除予定を処理し、R2 の実体も1ページ照合する。 */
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
        const swept = await sweepUntrackedAvatars(
          env.ATTACHMENTS,
          repository,
          logger,
        );
        logger.info("アバター画像の定期削除を終了しました", {
          processed: pending.length,
          failed,
          ...swept,
        });
      }),
  };
}
