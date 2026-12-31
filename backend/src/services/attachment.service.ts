// Service：メッセージの添付のアップロードと配信（#140）。HTTP は知らない。実体は R2（env.ATTACHMENTS）、行は D1。
// アップロードの判定の順（この順を変えない。本文はすべての判定の後に読む）：
//   部屋（通常の投稿用は message.service の requirePostable、返信用は requireReplyable）→ perm.attachment.upload（403）
//   → 名前・Content-Length・種類の上限（422）→ 公開範囲の指定（422。案件の部屋だけで指定できる。#148）
//   → 本文を読んで形式を検査（422）→ R2 に保存 → D1 に未投稿の行を登録
//   画像・文書はメモリに読み込んで検査し、画像は Exif を除いてから保存する。動画は先頭を検査し、FixedLengthStream で流して保存する。
//   受信したバイト数が Content-Length と違えば 422 で、保存物を残さない。
//   D1 の登録が失敗したら、保存した実体の削除を試みてから元のエラーを投げ直す（削除の失敗は error ログに残す）。
//   登録は保存の時点の資格を条件にする（#148。attachment.repository.ts の insertPending）。0行なら、保存した実体を消し、
//   部屋の判定を最初と同じ順で読み直して 404／403／409 にする。どれにも当たらなければ成功にしない（409）。
// 配信の判定の順：見えるか（attachment-visibility.sql.ts。見えなければ存在しない添付と同じ 404）
//   → DM なら perm.dm.message.view（一覧と同じ）・案件専用チャンネルなら perm.case.view（#148。R-64）
//   → perm.attachment.download（403）→ R2 から読む（実体がなければ 404）。
// 削除（#270。EP-1-11）の判定の順（この順を変えない）：
//   ① 見えるか（attachment-visibility.sql.ts。見えない・存在しない・削除済み・メッセージが削除済みは 404）→ 未投稿なら 409
//   → ② 本人か（403。logger.audit に not_author）→ ③ perm.attachment.delete.own → ④ 部屋の状態（message.service の requireAttachmentDeletable）
//   → ⑤ 本文のない投稿の、最後の見える添付なら 409（#270 の2つ目。監査に残さない。①〜④と同じ batch の条件で読み、崩れていれば①〜④を読み直す）
//   → ⑥ 再認証（最後）→ ⑦ 監査・印・索引の1回の batch（attachment-delete.sql.ts の deletable を条件にする）。
//   ⑦が0行なら①〜⑤を読み直し、理由があればその応答、なければ 409。成功したら、同じ要求の中で実体の削除を1回試す（attachment-purge.ts）。
//   後始末の失敗は 204 を変えず、error ログに残す（行は印つきで残り、attachmentPurgeJob が次の回に消す）。
// ログにファイル名・保存先のキーを出さない。
import { DrizzleQueryError } from "drizzle-orm";
import { withAttachments } from "../db/attachment.repository";
import type { PurgeCursor, PurgeTarget } from "../db/attachment-delete.sql";
import { withMessages } from "../db/message.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { inspectAttachment } from "../lib/attachment-inspection";
import { parseByteRange } from "../lib/byte-range";
import { stripExif, type ImageContentType } from "../lib/exif-strip";
import { createLogger, type Logger } from "../lib/logger/logger";
import { readExactBody } from "../lib/read-exact-body";
import { newUlid } from "../lib/ulid";
import {
  ATTACHMENT_SIZE_LIMITS,
  DEFAULT_PUBLICATION_VISIBILITY,
  MAX_ATTACHMENT_UPLOAD_BYTES,
  PUBLICATION_VISIBILITIES,
  attachmentKindFromName,
  isValidAttachmentName,
  type AttachmentKind,
  type PublicationVisibility,
} from "../../../shared/attachment-rules";
import type { CronJob } from "../scheduled";
import { purgeDeletedAttachments } from "./attachment-purge";
import { createAppAuthorizer } from "./authorizer";
import { assertRecentReauth } from "./credentials.service";
import { createMessageService, type RoomWriteKind } from "./message.service";

export type AttachmentActor = {
  userId: string;
  traceId: string;
  /** 削除だけが使う（再認証の時刻） */
  reauthenticatedAt?: string | null;
};

export type AttachmentUpload = {
  /** 元の名前。ない・読めない場合は null（422 にする） */
  name: string | null;
  contentLength: number | null;
  body: ReadableStream<Uint8Array> | null;
  /** 公開範囲の指定（クエリ。任意で、値はまだ確かめていない） */
  publicationVisibility: string | undefined;
};

export type UploadedAttachment = {
  id: string;
  name: string;
  kind: AttachmentKind;
  contentType: string;
  size: number;
  /** 案件の部屋なら公開範囲、ほかの部屋は null */
  publicationVisibility: PublicationVisibility | null;
};

type Dependencies = {
  authorizer: Pick<ReturnType<typeof createAppAuthorizer>, "authorize">;
};

/** 動画の形式の判定に使う先頭のバイト数 */
const VIDEO_HEAD_BYTES = 4096;
const STORAGE_PREFIX = "attachments/";
/** 未投稿の添付を残す時間（24時間） */
const PENDING_LIFETIME_MS = 24 * 60 * 60 * 1000;
const PENDING_CLEANUP_LIMIT = 100;
// 画面のアップロード上限（10分）を過ぎても、R2 から応答が戻らない時間に余裕を持たせる。
const STALE_UPLOAD_MS = 24 * 60 * 60 * 1000;
/** 削除済みの添付の後始末の、1ページの行数と、1回の実行で試す行の上限（失敗した行も数える） */
const PURGE_PAGE_SIZE = 100;
const PURGE_LIMIT_PER_RUN = 500;
const PENDING_DELETE_MESSAGE =
  "送信前の添付は、送信前の一覧で取り消してください";
/** ⑤（#270。利用者の決定2）：本文のない投稿の、最後の添付の削除の 409 */
const LAST_OF_BODYLESS_MESSAGE =
  "本文のない投稿の、最後の添付は削除できません。投稿ごと削除してください。";
const DELETE_STATE_CHANGED_MESSAGE =
  "状態が変わったため、削除できませんでした。読み込み直してからお試しください";

const invalid = (field: string, message: string) =>
  new AppError("VALIDATION_ERROR", message, { fields: [field] });

/** 受信したバイト数が Content-Length と合わない */
const lengthMismatch = () =>
  invalid("Content-Length", "ファイルを最後まで受け取れませんでした");
const unsupported = () => invalid("file", "このファイルの形式は添付できません");

function bucketOf(env: Env): R2Bucket {
  return env.ATTACHMENTS;
}

/** R2 のメッセージには保存先が含まれるため、ログには分類だけを渡す。 */
export function attachmentStorageErrorDetails(error: unknown) {
  const isLabel = (value: unknown): value is string =>
    typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value);
  const name =
    error instanceof Error && isLabel(error.name) ? error.name : "UnknownError";
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  return {
    name,
    code: isLabel(code) || Number.isSafeInteger(code) ? code : undefined,
  };
}

export function attachmentDatabaseErrorForLog(error: unknown) {
  // 共通ロガーは Drizzle の SQL と引数を伏せる。D1 から直接届くエラーの本文も出さない。
  return error instanceof DrizzleQueryError
    ? error
    : attachmentStorageErrorDetails(error);
}

export function createAttachmentService(
  env: Env,
  { authorizer }: Dependencies,
) {
  const bucket = bucketOf(env);

  const withMessageRules = <T>(
    run: (service: ReturnType<typeof createMessageService>) => Promise<T>,
  ) =>
    withMessages(env, (repository) =>
      run(createMessageService(repository, { authorizer })),
    );

  // 返さないと決めた本文の流れを閉じる。失敗しても主の処理の結果を変えず、error ログに残す（名前・キーは出さない）
  async function closeBody(body: ReadableStream, logger: Logger) {
    try {
      await body.cancel();
    } catch (error) {
      logger.error("添付の本文の流れを閉じられなかった", {
        error: attachmentStorageErrorDetails(error),
      });
    }
  }

  // 後始末の削除。失敗しても主の処理の結果を変えず、error ログに残す（キーは出さない）
  async function removeStored(key: string, logger: Logger) {
    try {
      const staged = await withAttachments(env, (repository) =>
        repository.stageFailedStorage(key),
      );
      if (!staged) return;
      try {
        await bucket.delete(key);
      } catch (error) {
        logger.error("添付の保存物の削除に失敗した", {
          error: attachmentStorageErrorDetails(error),
        });
        return;
      }
      await withAttachments(env, (repository) =>
        repository.finishStorageCleanup(key),
      );
    } catch (error) {
      logger.error("添付の後始末の記録に失敗した", {
        error: attachmentDatabaseErrorForLog(error),
      });
    }
  }

  function checkHeaders(upload: AttachmentUpload) {
    const { name, contentLength } = upload;
    if (name === null || !isValidAttachmentName(name))
      throw invalid("X-File-Name", "ファイル名を確かめてください");
    const kind = attachmentKindFromName(name);
    if (kind === null) throw unsupported();
    if (
      contentLength === null ||
      !Number.isSafeInteger(contentLength) ||
      contentLength <= 0
    )
      throw invalid("Content-Length", "ファイルの大きさを確かめてください");
    if (
      contentLength > MAX_ATTACHMENT_UPLOAD_BYTES ||
      contentLength > ATTACHMENT_SIZE_LIMITS[kind]
    )
      throw invalid("Content-Length", "ファイルが大きすぎます");
    return { name, contentLength };
  }

  /** 画像・文書：全体を読み、検査し（画像は Exif を除き）、保存する */
  async function storeWhole(
    key: string,
    name: string,
    upload: AttachmentUpload,
    contentLength: number,
    reserve: () => Promise<void>,
  ) {
    const bytes = await readExactBody(upload.body, contentLength);
    const inspected = await inspectAttachment(name, bytes);
    if (!inspected.ok || inspected.kind === "video") throw unsupported();
    let stored = bytes;
    if (inspected.kind === "image") {
      try {
        stored = stripExif(bytes, inspected.contentType as ImageContentType);
      } catch (error) {
        throw new AppError("VALIDATION_ERROR", "画像を読み取れませんでした", {
          fields: ["file"],
          cause: error,
        });
      }
    }
    await reserve();
    await bucket.put(key, stored);
    return { inspected, size: stored.length };
  }

  /** 動画：先頭を検査し、残りを FixedLengthStream で流して保存する。バイト数が合わなければ保存物を残さない */
  async function storeVideo(
    key: string,
    name: string,
    upload: AttachmentUpload,
    contentLength: number,
    logger: Logger,
    reserve: () => Promise<void>,
  ) {
    if (upload.body === null) throw lengthMismatch();
    const reader = upload.body.getReader();
    const head: Uint8Array[] = [];
    let total = 0;
    let finished = false;
    while (total < Math.min(VIDEO_HEAD_BYTES, contentLength)) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      head.push(value);
      total += value.length;
    }
    if (total > contentLength || (finished && total !== contentLength)) {
      await reader.cancel();
      throw lengthMismatch();
    }
    const headBytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of head) {
      headBytes.set(chunk, offset);
      offset += chunk.length;
    }
    const inspected = await inspectAttachment(name, headBytes);
    if (!inspected.ok || inspected.kind !== "video") {
      await reader.cancel();
      throw unsupported();
    }

    try {
      await reserve();
    } catch (error) {
      try {
        await reader.cancel();
      } catch {
        logger.error("添付の受信を止める操作に失敗した");
      }
      throw error;
    }

    const { readable, writable } = new FixedLengthStream(contentLength);
    const writer = writable.getWriter();
    // 片方が失敗したら、もう片方を止めて待ち続けないようにする。止める操作自体の失敗は、元の失敗の応答を変えずに error ログに残す
    const stopBoth = async (reason: unknown) => {
      const results = await Promise.allSettled([
        writer.abort(reason),
        reader.cancel(reason),
      ]);
      for (const result of results)
        if (result.status === "rejected")
          logger.error("添付の受信・保存を止める操作に失敗した", {
            error: result.reason,
          });
    };
    const pump = async () => {
      try {
        await writer.write(headBytes);
        let received = total;
        while (!finished) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.length;
          if (received > contentLength) {
            await reader.cancel();
            break;
          }
          await writer.write(value);
        }
        if (received !== contentLength) {
          await writer.abort(lengthMismatch());
          return false;
        }
        await writer.close();
        return true;
      } catch (error) {
        await stopBoth(error);
        throw error;
      }
    };
    const put = bucket.put(key, readable).catch(async (error: unknown) => {
      await stopBoth(error);
      throw error;
    });
    const [stored, pumped] = await Promise.allSettled([put, pump()]);
    if (pumped.status === "rejected") throw pumped.reason;
    if (!pumped.value) throw lengthMismatch();
    if (stored.status === "rejected") throw stored.reason;
    return { inspected, size: contentLength };
  }

  // 部屋の判定（アップロードの前と、登録が0行のときの読み直しで同じ順）。部屋が案件専用チャンネルかを返す
  async function requireRoom(
    actor: AttachmentActor,
    context: { roomId: string; threadParentId: string | null },
  ): Promise<{ caseRoom: boolean }> {
    const kind: RoomWriteKind = "upload";
    const { threadParentId } = context;
    return withMessageRules((service) =>
      threadParentId === null
        ? service.requirePostable(actor, context.roomId, kind)
        : service.requireReplyable(actor, threadParentId, kind),
    );
  }

  // 公開範囲の指定（任意）。全社員公開アーカイブの選択は案件の部屋だけにあるので、案件でない部屋では値によらず指定そのものを受け付けない
  function checkPublication(
    requested: string | undefined,
    caseRoom: boolean,
  ): PublicationVisibility {
    if (requested === undefined) return DEFAULT_PUBLICATION_VISIBILITY;
    const value = PUBLICATION_VISIBILITIES.find((item) => item === requested);
    if (value === undefined || !caseRoom)
      throw invalid("publicationVisibility", "公開範囲を確かめてください");
    return value;
  }

  async function store(
    actor: AttachmentActor,
    context: { roomId: string; threadParentId: string | null },
    upload: AttachmentUpload,
    caseRoom: boolean,
  ): Promise<UploadedAttachment> {
    const logger = createLogger({
      traceId: actor.traceId,
      userId: actor.userId,
    });
    const { name, contentLength } = checkHeaders(upload);
    const publicationVisibility = checkPublication(
      upload.publicationVisibility,
      caseRoom,
    );
    const key = `${STORAGE_PREFIX}${newUlid()}`;
    const id = newUlid();
    const location = {
      ...context,
      uploaderId: actor.userId,
      storageKey: key,
      publicationVisibility,
    };
    let reserved = false;
    const refuseChangedRoom = async () => {
      await requireRoom(actor, context);
      throw new AppError(
        "CONFLICT",
        "状態が変わったため、添付できませんでした。読み込み直してからお試しください",
      );
    };
    const reserve = async () => {
      reserved = await withAttachments(env, (repository) =>
        repository.reserveStorage(location),
      );
      if (!reserved) await refuseChangedRoom();
    };
    try {
      const { inspected, size } =
        attachmentKindFromName(name) === "video"
          ? await storeVideo(key, name, upload, contentLength, logger, reserve)
          : await storeWhole(key, name, upload, contentLength, reserve);
      if (!inspected.ok) throw unsupported();
      const inserted = await withAttachments(env, (repository) =>
        repository.insertPending({
          ...location,
          id,
          originalName: name,
          kind: inspected.kind,
          contentType: inspected.contentType,
          sizeBytes: size,
        }),
      );
      if (inserted === 0) await refuseChangedRoom();
      return {
        id,
        name,
        kind: inspected.kind,
        contentType: inspected.contentType,
        size,
        publicationVisibility: caseRoom ? publicationVisibility : null,
      };
    } catch (error) {
      if (reserved) await removeStored(key, logger);
      throw error;
    }
  }

  const authorizeUpload = (actor: AttachmentActor) =>
    authorizer.authorize({ userId: actor.userId }, "perm.attachment.upload", {
      type: "company",
    });

  // 削除してよいかを①〜⑤の順に確かめ、削除の対象を返す（⑥再認証・⑦書き込みは呼び出し側）
  async function requireDeletable(
    actor: AttachmentActor,
    attachmentId: string,
  ) {
    const target = await requireDeletableRoom(actor, attachmentId);
    // ⑤は①〜④と同じ batch の条件で読む。条件が崩れていれば①〜④を読み直して、その理由で断る
    const last = await withAttachments(env, (repository) =>
      repository.lastOfBodylessIfDeletable(attachmentId, actor.userId),
    );
    if (last === null) {
      await requireDeletableRoom(actor, attachmentId);
      throw new AppError("CONFLICT", DELETE_STATE_CHANGED_MESSAGE);
    }
    // 状態の衝突で、権限の拒否ではないので、監査に残さない（未投稿の 409 と同じ）
    if (last) throw new AppError("CONFLICT", LAST_OF_BODYLESS_MESSAGE);
    return target;
  }

  // ①〜④
  async function requireDeletableRoom(
    actor: AttachmentActor,
    attachmentId: string,
  ) {
    const target = await withAttachments(env, (repository) =>
      repository.findForDeletion(attachmentId, actor.userId),
    );
    if (target === null)
      throw new AppError("NOT_FOUND", "添付が見つかりません");
    const { messageId } = target;
    if (messageId === null)
      throw new AppError("CONFLICT", PENDING_DELETE_MESSAGE);
    if (target.uploaderId !== actor.userId) {
      createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
        "attachment.delete",
        attachmentId,
        "failure",
        { reason: "not_author" },
      );
      throw new AppError("FORBIDDEN", "他の人の添付は削除できません");
    }
    await withMessageRules((service) =>
      service.requireAttachmentDeletable(actor, {
        attachmentId,
        roomId: target.roomId,
      }),
    );
    return { ...target, messageId };
  }

  return {
    async uploadToRoom(
      actor: AttachmentActor,
      roomId: string,
      upload: AttachmentUpload,
    ) {
      const context = { roomId, threadParentId: null };
      const { caseRoom } = await requireRoom(actor, context);
      await authorizeUpload(actor);
      return store(actor, context, upload, caseRoom);
    },
    async uploadToReply(
      actor: AttachmentActor,
      parentId: string,
      upload: AttachmentUpload,
    ) {
      const parent = await withMessageRules((service) =>
        service.requireReplyable(actor, parentId, "upload"),
      );
      await authorizeUpload(actor);
      return store(
        actor,
        { roomId: parent.roomId, threadParentId: parentId },
        upload,
        parent.caseRoom,
      );
    },
    async remove(actor: AttachmentActor, attachmentId: string): Promise<void> {
      const target = await requireDeletable(actor, attachmentId);
      assertRecentReauth(actor.reauthenticatedAt ?? null, new Date());
      const marked = await withAttachments(env, (repository) =>
        repository.markDeleted({
          attachmentId,
          messageId: target.messageId,
          roomId: target.roomId,
          userId: actor.userId,
          deletedAt: new Date().toISOString(),
          traceId: actor.traceId,
        }),
      );
      if (marked === 0) {
        // 確認の後に状態が変わった。理由があればその応答、分からなくても成功にしない
        await requireDeletable(actor, attachmentId);
        throw new AppError("CONFLICT", DELETE_STATE_CHANGED_MESSAGE);
      }
      const logger = createLogger({
        traceId: actor.traceId,
        userId: actor.userId,
      });
      // 実体の削除を1回試す。後始末の失敗は削除の結果を変えず、error ログに残す
      try {
        await purgeDeletedAttachments(env, [target], logger);
      } catch (error) {
        logger.error("添付の後始末に失敗した", { error });
      }
    },
    async download(
      actor: AttachmentActor,
      attachmentId: string,
      rangeHeader: string | null,
    ) {
      const attachment = await withAttachments(env, (repository) =>
        repository.findVisible(attachmentId, actor.userId),
      );
      if (attachment === null)
        throw new AppError("NOT_FOUND", "添付が見つかりません");
      if (attachment.isDirect)
        await authorizer.authorize(
          { userId: actor.userId },
          "perm.dm.message.view",
          { type: "company" },
        );
      if (attachment.isCase)
        await authorizer.authorize({ userId: actor.userId }, "perm.case.view", {
          type: "company",
        });
      await authorizer.authorize(
        { userId: actor.userId },
        "perm.attachment.download",
        { type: "company" },
      );
      const range = parseByteRange(rangeHeader, attachment.sizeBytes);
      const object = await bucket.get(
        attachment.storageKey,
        range === null
          ? undefined
          : {
              range: {
                offset: range.start,
                length: range.end - range.start + 1,
              },
            },
      );
      // 行はあるが実体がない（後始末の途中など）。存在しない添付と同じ扱いにする
      if (object === null)
        throw new AppError("NOT_FOUND", "添付が見つかりません");
      // 最初の確認の後に、案件のアーカイブなどで閲覧の資格が変わっていないかを、本文を返す直前に確かめ直す。
      // 失ったら、ファイル名も本文も返さない（取得した本文の流れは使わずに閉じる。#151 R3）
      // 確かめ直し自体が失敗しても、本文の流れを閉じてから元のエラーを届ける。閉じる処理の失敗は結果を変えず、ログに残す
      const logger = createLogger({
        traceId: actor.traceId,
        userId: actor.userId,
      });
      let current;
      try {
        current = await withAttachments(env, (repository) =>
          repository.findVisible(attachmentId, actor.userId),
        );
      } catch (error) {
        await closeBody(object.body, logger);
        throw error;
      }
      if (current === null || current.storageKey !== attachment.storageKey) {
        await closeBody(object.body, logger);
        throw new AppError("NOT_FOUND", "添付が見つかりません");
      }
      return {
        name: attachment.originalName,
        kind: attachment.kind,
        contentType: attachment.contentType,
        size: attachment.sizeBytes,
        range,
        body: object.body,
      };
    },
  };
}

export type AttachmentService = ReturnType<typeof createAttachmentService>;

export function withAttachmentService<T>(
  env: Env,
  actor: AttachmentActor,
  run: (service: AttachmentService) => Promise<T>,
): Promise<T> {
  return withRoleAssignments(env, (roles) =>
    run(
      createAttachmentService(env, {
        authorizer: createAppAuthorizer(roles, {
          logger: createLogger({
            traceId: actor.traceId,
            userId: actor.userId,
          }),
        }),
      }),
    ),
  );
}

/** 未投稿の添付の掃除。行を外すときは保存先を保持し、R2 の削除が成功してから記録を外す。 */
export function attachmentCleanupJob(): CronJob {
  return {
    cron: "17 18 * * *",
    name: "attachment-cleanup",
    run: async (env) => {
      const logger = createLogger();
      const now = Date.now();
      const boundary = new Date(now - PENDING_LIFETIME_MS).toISOString();
      await withAttachments(env, (repository) =>
        repository.recoverStaleUploads(
          new Date(now - STALE_UPLOAD_MS).toISOString(),
          PENDING_CLEANUP_LIMIT,
        ),
      );
      const removed = await withAttachments(env, (repository) =>
        repository.deletePendingBefore(boundary, PENDING_CLEANUP_LIMIT),
      );
      const waiting = await withAttachments(env, (repository) =>
        repository.listStorageCleanup(PENDING_CLEANUP_LIMIT + 1),
      );
      const keys = waiting.slice(0, PENDING_CLEANUP_LIMIT);
      let failed = 0;
      for (const key of keys) {
        try {
          await bucketOf(env).delete(key);
        } catch (error) {
          failed += 1;
          logger.error("attachment-cleanup：保存物の削除に失敗した", {
            error: attachmentStorageErrorDetails(error),
          });
          await withAttachments(env, (repository) =>
            repository.delayStorageCleanup(key),
          );
          continue;
        }
        await withAttachments(env, (repository) =>
          repository.finishStorageCleanup(key),
        );
      }
      const pendingRemain =
        removed.length === PENDING_CLEANUP_LIMIT &&
        (await withAttachments(env, (repository) =>
          repository.hasPendingBefore(boundary),
        ));
      if (pendingRemain || waiting.length > keys.length || failed > 0)
        logger.info("attachment-cleanup：掃除の残りを次回に持ち越す", {
          pendingRemain,
          storageRemain: waiting.length > keys.length || failed > 0,
        });
      logger.info("attachment-cleanup：掃除を終了", {
        deletedRows: removed.length,
        failedObjects: failed,
      });
    },
  };
}

/**
 * 削除済みの添付の後始末（#270。Cron。既存の毎日の式 "17 18 * * *"〔日本時間 03:17〕に相乗りする）。
 * 失敗したことのない行を (deleted_at, id) の昇順に先に、その後に失敗したことのある行を (purge_failed_at, id) の昇順に、1ページずつ読む。
 * 次のページは直前のページの最後のキーより後。失敗したことのある行は、この実行の開始より前に失敗した行だけを読む
 * （この実行の中で失敗を書いた行を、後ろのページで読み直さない）。
 * 1回の実行で試す行は PURGE_LIMIT_PER_RUN まで（失敗した行も数える）。残りは次の回に、先頭から読む。
 */
export function attachmentPurgeJob(): CronJob {
  return {
    cron: "17 18 * * *",
    name: "attachment-purge",
    run: async (env) => {
      const logger = createLogger();
      const failedBefore = new Date().toISOString();
      let after: PurgeCursor["after"] = null;
      let readRows = 0;
      let purgedRows = 0;
      let failedObjects = 0;
      while (readRows < PURGE_LIMIT_PER_RUN) {
        const cursor: PurgeCursor = { failedBefore, after };
        const rows: PurgeTarget[] = await withAttachments(env, (repository) =>
          repository.listPurgeTargets(
            cursor,
            Math.min(PURGE_PAGE_SIZE, PURGE_LIMIT_PER_RUN - readRows),
          ),
        );
        const last = rows.at(-1);
        if (last === undefined) break;
        readRows += rows.length;
        const result = await purgeDeletedAttachments(env, rows, logger);
        purgedRows += result.purgedRows;
        failedObjects += result.failedObjects;
        // 位置は読んだときの値で決める（この実行で失敗を書いても、読んだ順は変わらない）
        after =
          last.purgeFailedAt === null
            ? { phase: "fresh", deletedAt: last.deletedAt, id: last.id }
            : {
                phase: "failed",
                purgeFailedAt: last.purgeFailedAt,
                id: last.id,
              };
      }
      const resume = after;
      const reachedLimit =
        readRows >= PURGE_LIMIT_PER_RUN &&
        (
          await withAttachments(env, (repository) =>
            repository.listPurgeTargets({ failedBefore, after: resume }, 1),
          )
        ).length > 0;
      logger.info("attachment-purge：後始末を終了", {
        readRows,
        purgedRows,
        failedObjects,
        reachedLimit,
      });
    },
  };
}
