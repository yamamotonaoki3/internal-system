// Repository：メッセージの添付（#140）。DB へのアクセスはこの層に閉じ込める（R2 の実体は Service が扱う）。
// 結び付け（bindAttachments）は、投稿・返信の条件付きの INSERT と同じ db.batch に入れる文を返す。
//   UPDATE の条件：id が指定のもの・本人がアップロード・同じ部屋・未投稿・同じ文脈（通常の投稿は thread_parent_id IS NULL、返信は親の ID）
//   直後の確かめ：結び付いた件数が指定と同じで、上限（件数・合計）以内。合わなければ NOT NULL の違反で batch 全体を取り消す
//   （D1 の batch は1つのトランザクションなので、メッセージも作られない。docs/project-rules.md「db.batch の前提の確認」）。
// 0件で取り消されたときの原因（404・409・422）は、Service が findForBinding で読み直して分ける。
// 未投稿の行の登録（insertPending）は、保存の時点の資格を条件にした INSERT … SELECT … WHERE にする（#148）。
//   Service の確認の後、ファイルの受信中に資格を失った人の行を残さないため。0行の原因は Service が読み直して分ける。
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import {
  attachmentStorageOperations,
  messageAttachments,
  messages,
} from "../../db/schema";
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_TOTAL_BYTES,
  DEFAULT_PUBLICATION_VISIBILITY,
  type AttachmentContentType,
  type AttachmentKind,
  type PublicationVisibility,
} from "../../../shared/attachment-rules";
import {
  deletePurgedRow,
  listDeletedOfMessage,
  lastOfBodylessIfDeletable,
  listPurgeTargets,
  markAttachmentDeleted,
  markPurgeFailed,
  type AttachmentDeletion,
  type PurgeCursor,
} from "./attachment-delete.sql";
import {
  attachmentReadable,
  attachmentVisible,
} from "./attachment-visibility.sql";
import {
  attachmentUploadReservedSql,
  finishAttachmentUpload,
  recoverStaleUploadsStatements,
  reserveAttachmentStorage,
  stageFailedAttachmentUpload,
  stagePendingCleanupStatements,
} from "./attachment-storage.sql";
import { caseRoomOpen } from "./case-room.sql";
import {
  activeChannelMember,
  announcementPostable,
} from "./channel-member.sql";
import { withDatabase, type Database } from "./database";
import { departmentWritable } from "./department-writable.sql";
import { messageReadableBy } from "./room-visibility.sql";

/** API で返す添付の項目（保存先のキーは含めない） */
export type AttachmentView = {
  id: string;
  name: string;
  kind: AttachmentKind;
  contentType: AttachmentContentType;
  size: number;
};

export type PendingAttachmentInsert = {
  id: string;
  roomId: string;
  threadParentId: string | null;
  uploaderId: string;
  storageKey: string;
  originalName: string;
  kind: AttachmentKind;
  contentType: AttachmentContentType;
  sizeBytes: number;
  /** 公開範囲（全社員公開アーカイブで公開できる、は案件の部屋だけ。省略で既定値に落とさない） */
  publicationVisibility: PublicationVisibility;
};

export type AttachmentBinding = {
  messageId: string;
  roomId: string;
  uploaderId: string;
  /** 通常の投稿は null、返信は親の ID */
  threadParentId: string | null;
  attachmentIds: readonly string[];
};

/**
 * 未投稿の添付を登録してよい、保存の時点の資格（部屋の種類によらない1つの条件。Service の requirePostable・requireReplyable の拒否と同じ範囲）：
 *   チャンネル：未アーカイブで、アップロードした人が有効な参加者・案件専用チャンネルなら案件が進行中
 *     ・部署に属する場合は部署が有効。部屋への添付でお知らせ専用なら、部署のオーナーか全体管理者（投稿と同じ）
 *   DM：アップロードした人が当事者で、当事者に無効な社員がいない
 *   返信への添付なら、親が同じ部屋のトップレベルの投稿で、削除されていない
 *   参加者限定でない公開範囲は、案件専用チャンネルだけ（Service の 422 と同じ範囲の二重の守り）
 */
type AttachmentStorageInput = Pick<
  PendingAttachmentInsert,
  | "roomId"
  | "threadParentId"
  | "uploaderId"
  | "storageKey"
  | "publicationVisibility"
>;

function pendingInsertable(input: AttachmentStorageInput) {
  const publication = sql`(${input.publicationVisibility} = ${DEFAULT_PUBLICATION_VISIBILITY}
    OR EXISTS (SELECT 1 FROM cases pk WHERE pk.channel_id = ${input.roomId}))`;
  return sql`${roomInsertable(input)} AND ${publication}`;
}

function roomInsertable(input: AttachmentStorageInput) {
  const canPostAnnouncement =
    input.threadParentId === null
      ? announcementPostable(
          { purpose: sql`c.purpose`, departmentId: sql`c.department_id` },
          input.uploaderId,
        )
      : sql`1`;
  const room = sql`(
    EXISTS (
      SELECT 1 FROM channels c
      WHERE c.room_id = ${input.roomId} AND c.deleted_at IS NULL
        AND ${activeChannelMember(sql`c.room_id`, input.uploaderId)}
        AND ${caseRoomOpen(sql`c.room_id`)}
        AND ${departmentWritable(sql`c.department_id`)}
        AND ${canPostAnnouncement})
    OR (
      EXISTS (SELECT 1 FROM conversation_members dm WHERE dm.conversation_id = ${input.roomId} AND dm.user_id = ${input.uploaderId})
      AND NOT EXISTS (SELECT 1 FROM conversation_members cv JOIN users u ON u.id = cv.user_id WHERE cv.conversation_id = ${input.roomId} AND u.is_active = 0)))`;
  if (input.threadParentId === null) return room;
  return sql`${room} AND EXISTS (
    SELECT 1 FROM messages p
    WHERE p.id = ${input.threadParentId} AND p.room_id = ${input.roomId}
      AND p.parent_message_id IS NULL AND p.deleted_at IS NULL)`;
}

/** 結び付けの確かめで batch が取り消された（原因は呼び出し側が読み直して分ける） */
export class AttachmentBindError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("添付を結び付けられませんでした", options);
    this.name = "AttachmentBindError";
  }
}

/** 結び付けの確かめの違反（messages.room_id の NOT NULL）だけを AttachmentBindError にする。ほかのエラーは変えない */
export function translateAttachmentBindError(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (/NOT NULL constraint failed: messages\.room_id/i.test(current.message))
      return new AttachmentBindError({ cause: error });
    current = current.cause;
  }
  return error;
}

/** 投稿・返信の batch の末尾に足す文（添付がなければ空） */
export function bindAttachments(db: Database, input: AttachmentBinding) {
  if (input.attachmentIds.length === 0) return [];
  const ids = JSON.stringify(input.attachmentIds);
  const a = messageAttachments;
  const bind = db
    .update(a)
    .set({ messageId: input.messageId })
    .where(
      and(
        sql`${a.id} IN (SELECT value FROM json_each(${ids}))`,
        eq(a.uploaderId, input.uploaderId),
        eq(a.roomId, input.roomId),
        isNull(a.messageId),
        input.threadParentId === null
          ? isNull(a.threadParentId)
          : eq(a.threadParentId, input.threadParentId),
        sql`EXISTS (SELECT 1 FROM messages WHERE id = ${input.messageId})`,
      ),
    );
  // 結び付いた件数と合計が合わなければ、メッセージの room_id を NULL にして batch 全体を取り消す
  const bound = sql`(SELECT COUNT(*) FROM message_attachments WHERE message_id = ${input.messageId})`;
  const total = sql`(SELECT COALESCE(SUM(size_bytes), 0) FROM message_attachments WHERE message_id = ${input.messageId})`;
  const guard = db
    .update(messages)
    .set({
      roomId: sql`CASE WHEN ${bound} = ${input.attachmentIds.length}
        AND ${bound} <= ${MAX_ATTACHMENTS_PER_MESSAGE}
        AND ${total} <= ${MAX_ATTACHMENT_TOTAL_BYTES}
        THEN ${messages.roomId} ELSE NULL END`,
    })
    .where(eq(messages.id, input.messageId));
  return [bind, guard] as const;
}

const viewColumns = {
  id: messageAttachments.id,
  messageId: messageAttachments.messageId,
  name: messageAttachments.originalName,
  kind: messageAttachments.kind,
  contentType: messageAttachments.contentType,
  size: messageAttachments.sizeBytes,
};

/** メッセージごとの添付（ID の昇順）。削除済みのメッセージの扱いは呼び出し側（toItem が [] にする） */
export async function loadMessageAttachments(
  db: Database,
  messageIds: readonly string[],
  viewerId: string,
): Promise<Map<string, AttachmentView[]>> {
  const result = new Map<string, AttachmentView[]>();
  if (messageIds.length === 0) return result;
  const rows = await db
    .select(viewColumns)
    .from(messageAttachments)
    .where(
      sql`${messageAttachments.messageId} IN (SELECT value FROM json_each(${JSON.stringify(messageIds)}))
        AND ${messageAttachments.deletedAt} IS NULL
        AND ${messageReadableBy(sql`${messageAttachments.messageId}`, viewerId)}`,
    )
    .orderBy(asc(messageAttachments.messageId), asc(messageAttachments.id));
  for (const { messageId, ...row } of rows) {
    if (messageId === null) continue;
    const list = result.get(messageId) ?? [];
    list.push({
      ...row,
      kind: row.kind as AttachmentKind,
      contentType: row.contentType as AttachmentContentType,
    });
    result.set(messageId, list);
  }
  return result;
}

/** 結び付けが取り消された原因を分けるための読み直し（存在する行だけを返す） */
export async function findForBinding(
  db: Database,
  attachmentIds: readonly string[],
) {
  if (attachmentIds.length === 0) return [];
  return db
    .select({
      id: messageAttachments.id,
      roomId: messageAttachments.roomId,
      threadParentId: messageAttachments.threadParentId,
      messageId: messageAttachments.messageId,
      uploaderId: messageAttachments.uploaderId,
      sizeBytes: messageAttachments.sizeBytes,
    })
    .from(messageAttachments)
    .where(inArray(messageAttachments.id, [...attachmentIds]));
}

export function createAttachmentRepository(db: Database) {
  return {
    /** 見てよい添付だけを返す（条件は attachment-visibility.sql.ts）。見えない・存在しないは null */
    async findVisible(attachmentId: string, viewerId: string) {
      const rows = await db
        .select({
          id: messageAttachments.id,
          storageKey: messageAttachments.storageKey,
          originalName: messageAttachments.originalName,
          kind: messageAttachments.kind,
          contentType: messageAttachments.contentType,
          sizeBytes: messageAttachments.sizeBytes,
          // 列は入れ子の SQL で渡す（直接書くと表名なしになり、内側の conversations.room_id と解釈される）
          isDirect:
            sql<boolean>`EXISTS (SELECT 1 FROM conversations cv WHERE cv.room_id = ${sql`${messageAttachments.roomId}`})`.mapWith(
              Boolean,
            ),
          // 案件専用チャンネルの添付か（#148。配信に perm.case.view を求める）
          isCase:
            sql<boolean>`EXISTS (SELECT 1 FROM cases k WHERE k.channel_id = ${sql`${messageAttachments.roomId}`})`.mapWith(
              Boolean,
            ),
        })
        .from(messageAttachments)
        .where(
          and(
            eq(messageAttachments.id, attachmentId),
            attachmentReadable(viewerId),
          ),
        )
        .limit(1);
      const row = rows[0];
      if (row === undefined) return null;
      return {
        ...row,
        kind: row.kind as AttachmentKind,
        contentType: row.contentType as AttachmentContentType,
      };
    },
    /** 削除の判定の材料（#270）。見えない・存在しない・削除済みは null（条件は attachment-visibility.sql.ts） */
    async findForDeletion(attachmentId: string, viewerId: string) {
      const rows = await db
        .select({
          id: messageAttachments.id,
          roomId: messageAttachments.roomId,
          messageId: messageAttachments.messageId,
          uploaderId: messageAttachments.uploaderId,
          storageKey: messageAttachments.storageKey,
        })
        .from(messageAttachments)
        .where(
          and(
            eq(messageAttachments.id, attachmentId),
            attachmentVisible(viewerId),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },
    /** 削除してよいときだけ、監査・削除の印・索引を書き、印を付けた行数（1 か 0）を返す */
    markDeleted: (input: AttachmentDeletion) =>
      markAttachmentDeleted(db, input),
    /** ⑤の判定の材料（#270）。⑤を除いた削除の条件が成り立たなければ null */
    lastOfBodylessIfDeletable: (attachmentId: string, userId: string) =>
      lastOfBodylessIfDeletable(db, attachmentId, userId),
    listPurgeTargets: (cursor: PurgeCursor, limit: number) =>
      listPurgeTargets(db, cursor, limit),
    listDeletedOfMessage: (messageId: string) =>
      listDeletedOfMessage(db, messageId),
    deletePurgedRow: (attachmentId: string) =>
      deletePurgedRow(db, attachmentId),
    markPurgeFailed: (attachmentId: string, failedAt: string) =>
      markPurgeFailed(db, attachmentId, failedAt),
    async reserveStorage(input: AttachmentStorageInput) {
      const row = await reserveAttachmentStorage(
        db,
        input,
        pendingInsertable(input),
      ).get();
      return row !== undefined;
    },
    async stageFailedStorage(storageKey: string) {
      const row = await stageFailedAttachmentUpload(db, storageKey).get();
      return row !== undefined;
    },
    async recoverStaleUploads(boundary: string, limit: number) {
      await db.batch([...recoverStaleUploadsStatements(db, boundary, limit)]);
    },
    async listStorageCleanup(limit: number) {
      const rows = await db
        .select({ storageKey: attachmentStorageOperations.storageKey })
        .from(attachmentStorageOperations)
        .where(eq(attachmentStorageOperations.state, "cleanup"))
        .orderBy(
          attachmentStorageOperations.createdAt,
          attachmentStorageOperations.storageKey,
        )
        .limit(limit);
      return rows.map(({ storageKey }) => storageKey);
    },
    async finishStorageCleanup(storageKey: string) {
      await db
        .delete(attachmentStorageOperations)
        .where(
          and(
            eq(attachmentStorageOperations.storageKey, storageKey),
            eq(attachmentStorageOperations.state, "cleanup"),
          ),
        );
    },
    async delayStorageCleanup(storageKey: string) {
      await db
        .update(attachmentStorageOperations)
        .set({ createdAt: sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')` })
        .where(
          and(
            eq(attachmentStorageOperations.storageKey, storageKey),
            eq(attachmentStorageOperations.state, "cleanup"),
          ),
        );
    },
    /** 資格（pendingInsertable）を満たすときだけ1行を登録し、登録した行数（1 か 0）を返す */
    async insertPending(input: PendingAttachmentInsert): Promise<number> {
      // Drizzle の INSERT ... SELECT は表定義の列順を使う。
      // 添付行への登録と保存中の記録の終了を同じバッチで行う。
      const insert = db
        .insert(messageAttachments)
        .select(
          sql`
        SELECT ${input.id}, ${input.roomId}, ${input.threadParentId}, NULL, ${input.uploaderId}, ${input.storageKey},
          ${input.originalName}, ${input.kind}, ${input.contentType}, ${input.sizeBytes}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          ${input.publicationVisibility}, NULL, NULL, NULL
        WHERE ${pendingInsertable(input)} AND ${attachmentUploadReservedSql(input)}`,
        )
        .returning({ id: messageAttachments.id });
      const [rows] = await db.batch([
        insert,
        finishAttachmentUpload(db, input.storageKey),
      ]);
      return rows.length;
    },
    /** 行を外すのと同じバッチで、R2 の削除に必要な部屋とキーを記録する */
    async deletePendingBefore(
      boundary: string,
      limit = 100,
    ): Promise<string[]> {
      const [, rows] = await db.batch([
        ...stagePendingCleanupStatements(db, boundary, limit),
      ]);
      return rows.map((row) => row.storageKey);
    },
    async hasPendingBefore(boundary: string): Promise<boolean> {
      const row = await db
        .select({ id: messageAttachments.id })
        .from(messageAttachments)
        .where(
          and(
            isNull(messageAttachments.messageId),
            lt(messageAttachments.createdAt, boundary),
          ),
        )
        .limit(1)
        .get();
      return row !== undefined;
    },
  };
}

export type AttachmentRepository = ReturnType<
  typeof createAttachmentRepository
>;

/** Repository を使う間だけ DB につなぐ */
export function withAttachments<T>(
  env: Env,
  run: (repository: AttachmentRepository) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createAttachmentRepository(db)));
}
