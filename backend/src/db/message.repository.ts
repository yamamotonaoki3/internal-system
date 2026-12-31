// Repository：メッセージの一覧と投稿（#201）。DB へのアクセスはこの層に閉じ込める。
// 投稿は条件付きの INSERT 1文。「部屋の中では、コミットの順に ID が必ず増える」を DB で保証する（D1 は書き込みを直列に実行する）。
// ID が部屋の最大以下だと挿入されない（0 行）。取りこぼし防止の理由は docs/design/messages.md。
import {
  syncAttachmentIndexStatements,
  syncMessageIndexStatements,
} from "./search-index.sql";
import { and, asc, desc, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  channels as channelTable,
  conversationMembers,
  departments,
  messages,
  rooms,
  users,
} from "../../db/schema";
import { afterCursor, afterId, toAfterIdPage, toPage } from "../lib/cursor";
import type { CursorPayload } from "../lib/cursor";
import type { Mention } from "../../../shared/message-rules";
import { createProfileRepository } from "./profile.repository";
import { roomReadableBy, roomViewableBy } from "./room-visibility.sql";
import {
  activeMentionNames,
  guardInsertedMessage,
  insertMentionNotifications,
  insertMessageMentions,
  loadMessageMentions,
  translateMessageInsertError,
  MessageInsertGuardError,
} from "./message-mentions.sql";
import { isUlid } from "../lib/ulid";
import { createChannelRepository } from "./channel.repository";
import { closeCallVisibleSql } from "./channel-close-call.sql";
import { withDatabase, type Database } from "./database";
import { departmentWritable } from "./department-writable.sql";
import { assertBodyOrAttachments, fromStoredBody } from "./message-body";
import {
  deleteByGlobalAdmin,
  deleteIfModifiable,
  updateBodyIfModifiable,
  visibleAttachmentCountIfModifiable,
} from "./message-modify.sql";
import {
  addReactionIfReactable,
  loadMessageReactions,
  loadReactionsIfReactable,
  removeReactionIfReactable,
  type Reaction,
} from "./message-reactions.sql";
import { insertReplyIfOrdered } from "./reply-insert.sql";
import {
  AttachmentBindError,
  bindAttachments,
  findForBinding,
  loadMessageAttachments,
  translateAttachmentBindError,
  type AttachmentView,
} from "./attachment.repository";
import {
  activeChannelMember,
  announcementPostable,
} from "./channel-member.sql";
import { caseRoomOpen } from "./case-room.sql";
import {
  activeCaseRoom,
  decisionShareUnclaimed,
  guardDecisionShareReceipt,
  insertDecisionShareReceipt,
  readDecisionShareReceipt,
  translateDecisionShareError,
  type DecisionShareInsert,
  type DecisionShareReceiptRow,
} from "./decision-share-receipt.sql";

export class AnnouncementDeletePreconditionError extends Error {
  override readonly name = "AnnouncementDeletePreconditionError";
}

function translateError(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (
      /^(?:D1_ERROR: )?(?:NOT NULL|UNIQUE) constraint failed: announcement_deletions\.message_id(?:$|:)/i.test(
        current.message,
      )
    ) {
      return new AnnouncementDeletePreconditionError(
        "お知らせの直接削除の前提が変わりました",
        { cause: error },
      );
    }
    current = current.cause;
  }
  return error;
}

export type MessageItem = {
  id: string;
  roomId: string;
  /** displayName は投稿時点の表示名、isActive は投稿者の今の有効・無効 */
  author: { id: string; displayName: string; isActive: boolean };
  /** 削除済みは null（本文は DB に残すが、API では返さない） */
  body: string | null;
  createdAt: string;
  /** 編集済みなら最後の編集の日時。削除済みは null */
  editedAt: string | null;
  deleted: boolean;
  /** 返信なら親の ID、通常の投稿は null（#137。返信は1段だけ） */
  parentMessageId: string | null;
  /** 通常の投稿への返信の件数（削除済みの返信も数える）。返信自身は 0 */
  replyCount: number;
  mentions: Mention[];
  /** 種類ごとの集計（種類は最初に付けられた時刻の順）。削除済みは [] */
  reactions: Reaction[];
  /** 添付（ID の昇順。#140）。削除済みは [] */
  attachments: AttachmentView[];
};

export type MessageInsert = {
  id: string;
  roomId: string;
  senderId: string;
  senderDisplayName: string;
  body: string;
  /** 省略すると DB の現在時刻 */
  createdAt?: string;
  mentions?: readonly Mention[];
  /** 結び付ける未投稿の添付（#140。条件は attachment.repository.ts の bindAttachments） */
  attachmentIds?: readonly string[];
  /** 決定共有の1回の操作（#564）。あれば同じ batch で受付を書く（メンション・添付は付けない） */
  decisionShare?: DecisionShareInsert;
};

/** 決定共有の受付の照合に使う事実（#564）。receipt は同じ送信者・同じ番号の受付が無ければ null */
export type DecisionShareReceipt = {
  /** 要求先の部屋の今の投稿資格（SQL で確かめられる事実だけ） */
  postable: boolean;
  receipt: {
    messageId: string;
    roomId: string;
    createdAt: string;
    bodyDigest: string;
  } | null;
};

/** D1 から届いた受付の行。型の宣言を信じず、項目ごとに実行時に確かめる（#564） */
type UncheckedReceiptRow = {
  [K in keyof DecisionShareReceiptRow]?: unknown;
};

const RECEIPT_ROW_SHAPE_ERROR = "決定共有の受付の行の形が想定と違います";

/**
 * 受付の行を照合の事実にする。可否は数値の 0 か 1、受付の4項目はすべて null（受付なし）かすべて文字列（受付あり）だけを受け入れる。
 * 部分的な null・型の違い・項目の欠落を「受付なし」と読むと、同じ操作を2件目として保存しうるため、内部エラーにして保存にも照合にも進めない。
 */
function toDecisionShareReceipt(
  row: UncheckedReceiptRow | undefined,
): DecisionShareReceipt {
  if (row === undefined) throw new Error("決定共有の受付を読めませんでした");
  const { postable, messageId, roomId, createdAt, bodyDigest } = row;
  if (postable !== 0 && postable !== 1)
    throw new Error(RECEIPT_ROW_SHAPE_ERROR);
  const fields = [messageId, roomId, createdAt, bodyDigest];
  if (fields.every((value) => value === null))
    return { postable: postable === 1, receipt: null };
  if (
    typeof messageId !== "string" ||
    typeof roomId !== "string" ||
    typeof createdAt !== "string" ||
    typeof bodyDigest !== "string"
  )
    throw new Error(RECEIPT_ROW_SHAPE_ERROR);
  return {
    postable: postable === 1,
    receipt: { messageId, roomId, createdAt, bodyDigest },
  };
}

/** 投稿できるチャンネルの条件（insertIfOrdered の ②〜⑤）。決定共有の受付の読み取りも同じ部品を使う（#564） */
function channelPostable(roomId: string, senderId: string): SQL {
  return sql`EXISTS (
        SELECT 1 FROM channels c
        WHERE c.room_id = ${roomId} AND c.deleted_at IS NULL
          AND ${activeChannelMember(sql`c.room_id`, senderId)}
          AND ${caseRoomOpen(sql`c.room_id`)}
          AND ${announcementPostable({ purpose: sql`c.purpose`, departmentId: sql`c.department_id` }, senderId)}
          AND ${departmentWritable(sql`c.department_id`)})`;
}

/** 通常の投稿への返信の件数（削除済みも数える）。messages_parent_message_id_id_idx で数える。1つの SELECT に入れるので、項目の数でクエリは増えない */
const replyCountColumn =
  sql<number>`(SELECT COUNT(*) FROM messages r WHERE r.parent_message_id = ${messages.id})`.as(
    "reply_count",
  );

/** 返信の部屋（親の部屋）。親を主キーで1回引く */
const parentRoomOf = (parentMessageId: string) =>
  sql`(SELECT p.room_id FROM messages p WHERE p.id = ${parentMessageId})`;

const messageColumns = {
  id: messages.id,
  roomId: messages.roomId,
  senderId: messages.senderId,
  senderDisplayName: messages.senderDisplayName,
  body: messages.body,
  createdAt: messages.createdAt,
  editedAt: messages.editedAt,
  deletedAt: messages.deletedAt,
  parentMessageId: messages.parentMessageId,
  replyCount: replyCountColumn,
  authorIsActive: users.isActive,
};

/** 返信の一覧の項目。返信への返信はないので、件数は数えずに 0 とする */
// D1 の batch は列名を持つ行を返すので、整数名の列が先頭へ並び替わらないように別名を付ける。
const replyColumns = {
  ...messageColumns,
  replyCount: sql<number>`0`.as("reply_count"),
};

/** DB の行から API の項目を作る（スレッド一覧の親の項目も同じ形） */
export function toItem(
  row: {
    id: string;
    roomId: string;
    senderId: string;
    senderDisplayName: string;
    body: string;
    createdAt: string;
    editedAt: string | null;
    deletedAt: string | null;
    parentMessageId: string | null;
    replyCount: number;
    authorIsActive: boolean;
  },
  mentions: Mention[] = [],
  reactions: Reaction[] = [],
  attachments: AttachmentView[] = [],
): MessageItem {
  const deleted = row.deletedAt !== null;
  return {
    id: row.id,
    roomId: row.roomId,
    author: {
      id: row.senderId,
      displayName: row.senderDisplayName,
      isActive: row.authorIsActive,
    },
    body: deleted ? null : fromStoredBody(row.body),
    createdAt: row.createdAt,
    editedAt: deleted ? null : row.editedAt,
    deleted,
    parentMessageId: row.parentMessageId,
    replyCount: row.replyCount,
    mentions: deleted ? [] : mentions,
    reactions: deleted ? [] : reactions,
    attachments: deleted ? [] : attachments,
  };
}

function cursorFor(row: { id: string }): CursorPayload {
  if (!isUlid(row.id)) throw new Error("メッセージIDが不正です");
  return { v: row.id, id: row.id };
}

export function createMessageRepository(db: Database) {
  const channels = createChannelRepository(db);
  const profiles = createProfileRepository(db);
  const partnerMember = alias(conversationMembers, "partner_member");
  // 部屋の読み取り資格・状態とページを同じ batch で読み、拒否と正常な空のページを区別する。
  // closeCall（アーカイブ前の呼びかけの印。#501 PR-B2）も同じ文の1列で読み、問い合わせを増やさない。nowMs は印の期限を比べる時刻
  const roomReadState = (roomId: SQL, viewerId: string, nowMs: number) =>
    db
      .select({
        archived: sql<boolean>`${channelTable.deletedAt} IS NOT NULL`.mapWith(
          Boolean,
        ),
        closeCall: closeCallVisibleSql(roomId, viewerId, nowMs).mapWith(
          Boolean,
        ),
      })
      .from(rooms)
      .leftJoin(channelTable, eq(channelTable.roomId, rooms.id))
      .where(
        and(eq(rooms.id, roomId), roomReadableBy(sql`${rooms.id}`, viewerId)),
      );
  // messages.sender_id は NOT NULL の外部キーなので、INNER JOIN で行は減らない（users は主キーで引く）
  const selectWithAuthor = () =>
    db
      .select(messageColumns)
      .from(messages)
      .innerJoin(users, eq(users.id, messages.senderId));
  const selectReplyWithAuthor = () =>
    db
      .select(replyColumns)
      .from(messages)
      .innerJoin(users, eq(users.id, messages.senderId));
  return {
    // Service が資格を判定し、中身を読む SQL は取得時点の資格を roomReadableBy で確かめる。
    findRoomForViewer: channels.findForViewer,
    isDeletedForViewer: channels.isDeletedForViewer,
    /** 名簿を読む SQL に、閲覧者（visibleTo）がこの部屋をいま見てよい条件を入れる（資格の確認の後に無効化が確定しても、名簿を返さない） */
    async listMentionCandidates(
      options: Omit<
        Parameters<typeof profiles.listDirectory>[0],
        "onlyWhen"
      > & {
        visibleTo: { roomId: string; viewerId: string };
      },
    ) {
      const { visibleTo, ...query } = options;
      const page = await profiles.listDirectory({
        ...query,
        onlyWhen: roomViewableBy(sql`${visibleTo.roomId}`, visibleTo.viewerId),
      });
      return {
        items: page.items.map((item) => ({
          id: item.id,
          displayName: item.displayName,
          departmentName: item.department.name,
        })),
        nextCursor: page.nextCursor,
      };
    },
    activeMentionNames: (userIds: readonly string[]) =>
      activeMentionNames(db, userIds),
    /** 自分が当事者の DM なら、相手が有効かを返す（当事者でない・DM でない部屋は null） */
    async findDirectForParticipant(
      roomId: string,
      userId: string,
    ): Promise<{ partnerIsActive: boolean } | null> {
      const rows = await db
        .select({ partnerIsActive: users.isActive })
        .from(conversationMembers)
        .innerJoin(
          partnerMember,
          and(
            eq(
              partnerMember.conversationId,
              conversationMembers.conversationId,
            ),
            ne(partnerMember.userId, userId),
          ),
        )
        .innerJoin(users, eq(users.id, partnerMember.userId))
        .where(
          and(
            eq(conversationMembers.conversationId, roomId),
            eq(conversationMembers.userId, userId),
          ),
        );
      return rows[0] ?? null;
    },
    /** 編集・削除の前の確認用（部屋と投稿者と削除済みかだけ） */
    async findForModification(messageId: string): Promise<{
      id: string;
      roomId: string;
      senderId: string;
      deletedAt: string | null;
      parentMessageId: string | null;
    } | null> {
      const rows = await db
        .select({
          id: messages.id,
          roomId: messages.roomId,
          senderId: messages.senderId,
          deletedAt: messages.deletedAt,
          parentMessageId: messages.parentMessageId,
        })
        .from(messages)
        .where(eq(messages.id, messageId))
        .limit(1);
      return rows[0] ?? null;
    },
    /**
     * スレッドの親の確認用（#137）。ID で引くだけで、通常の投稿か返信かは parentMessageId で呼び出し側が見る。
     * 見えるか・参加者かは Service が部屋の情報で判定する。
     */
    async findThreadParent(messageId: string): Promise<{
      id: string;
      roomId: string;
      senderId: string;
      deletedAt: string | null;
      parentMessageId: string | null;
    } | null> {
      const rows = await db
        .select({
          id: messages.id,
          roomId: messages.roomId,
          senderId: messages.senderId,
          deletedAt: messages.deletedAt,
          parentMessageId: messages.parentMessageId,
        })
        .from(messages)
        .where(eq(messages.id, messageId))
        .limit(1);
      return rows[0] ?? null;
    },
    /** 1件の項目（スレッドの親の表示用。replyCount を含む）。reactedByMe は viewerId から決まる */
    async findItem(
      messageId: string,
      viewerId: string,
    ): Promise<MessageItem | null> {
      const rows = await selectWithAuthor()
        .where(
          and(
            eq(messages.id, messageId),
            roomReadableBy(sql`${messages.roomId}`, viewerId),
          ),
        )
        .limit(1);
      const row = rows[0];
      if (row === undefined) return null;
      const mentions = await loadMessageMentions(db, [row.id], viewerId);
      const reactions = await loadMessageReactions(db, [row.id], viewerId);
      const attachments = await loadMessageAttachments(db, [row.id], viewerId);
      return toItem(
        row,
        mentions.get(row.id) ?? [],
        reactions.get(row.id) ?? [],
        attachments.get(row.id) ?? [],
      );
    },
    async isDepartmentActive(departmentId: string): Promise<boolean> {
      const rows = await db
        .select({ isActive: departments.isActive })
        .from(departments)
        .where(eq(departments.id, departmentId))
        .limit(1);
      return rows[0]?.isActive ?? false;
    },
    updateBodyIfModifiable: (
      input: Parameters<typeof updateBodyIfModifiable>[1],
    ) => updateBodyIfModifiable(db, input),
    /** 編集できる条件が成り立つときだけ、見える添付の件数（#270）。成り立たなければ null */
    visibleAttachmentCountIfModifiable: (messageId: string, userId: string) =>
      visibleAttachmentCountIfModifiable(db, messageId, userId),
    deleteIfModifiable: (input: Parameters<typeof deleteIfModifiable>[1]) =>
      deleteIfModifiable(db, input),
    async deleteByGlobalAdmin(
      input: Parameters<typeof deleteByGlobalAdmin>[1],
    ) {
      try {
        await deleteByGlobalAdmin(db, input);
      } catch (error) {
        throw translateError(error);
      }
    },
    async findDisplayName(userId: string): Promise<string | null> {
      const row = await db.query.users.findFirst({
        columns: { displayName: true },
        where: (users, { eq: equals }) => equals(users.id, userId),
      });
      return row?.displayName ?? null;
    },
    /** 部屋の最大のID（返信も含む。メッセージがなければ null）。返信を除くと、ID の作り直しが終わらなくなる */
    async maxId(roomId: string): Promise<string | null> {
      const rows = await db
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.roomId, roomId))
        .orderBy(desc(messages.id))
        .limit(1);
      return rows[0]?.id ?? null;
    },
    /**
     * 新しい順。nextCursor は古い側の続き。viewerId は reactedByMe を決める見ている人（必須）。
     * nowMs は呼びかけの印の期限を比べる時刻（一覧4関数で同じ）。本番の Service は必ず時計の値を渡し、省略は既存の呼び出しの互換のためだけ
     */
    async listLatest(
      roomId: string,
      limit: number,
      cursor: CursorPayload | undefined,
      viewerId: string,
      nowMs: number = Date.now(),
    ) {
      const targetRoom = sql`${roomId}`;
      const [readState, rows] = await db.batch([
        roomReadState(targetRoom, viewerId, nowMs),
        selectWithAuthor()
          .where(
            and(
              eq(messages.roomId, roomId),
              isNull(messages.parentMessageId),
              roomReadableBy(targetRoom, viewerId),
              cursor === undefined
                ? undefined
                : afterCursor(
                    { sort: messages.id, id: messages.id },
                    cursor,
                    "desc",
                  ),
            ),
          )
          .orderBy(desc(messages.id))
          .limit(limit + 1),
      ]);
      const page = toPage(rows, limit, cursorFor);
      const ids = page.items.map((row) => row.id);
      const mentions = await loadMessageMentions(db, ids, viewerId);
      const reactions = await loadMessageReactions(db, ids, viewerId);
      const attachments = await loadMessageAttachments(db, ids, viewerId);
      return {
        readState: readState[0] ?? null,
        items: page.items.map((row) =>
          toItem(
            row,
            mentions.get(row.id) ?? [],
            reactions.get(row.id) ?? [],
            attachments.get(row.id) ?? [],
          ),
        ),
        nextCursor: page.nextCursor,
      };
    },
    /** ID昇順で after より後（after は含まない）。viewerId は listLatest と同じ */
    async listAfter(
      roomId: string,
      after: string,
      limit: number,
      viewerId: string,
      nowMs: number = Date.now(),
    ) {
      const targetRoom = sql`${roomId}`;
      const [readState, rows] = await db.batch([
        roomReadState(targetRoom, viewerId, nowMs),
        selectWithAuthor()
          .where(
            and(
              eq(messages.roomId, roomId),
              isNull(messages.parentMessageId),
              roomReadableBy(targetRoom, viewerId),
              afterId(messages.id, after),
            ),
          )
          .orderBy(asc(messages.id))
          .limit(limit + 1),
      ]);
      const page = toAfterIdPage(rows, limit);
      const ids = page.items.map((row) => row.id);
      const mentions = await loadMessageMentions(db, ids, viewerId);
      const reactions = await loadMessageReactions(db, ids, viewerId);
      const attachments = await loadMessageAttachments(db, ids, viewerId);
      return {
        readState: readState[0] ?? null,
        items: page.items.map((row) =>
          toItem(
            row,
            mentions.get(row.id) ?? [],
            reactions.get(row.id) ?? [],
            attachments.get(row.id) ?? [],
          ),
        ),
        hasMore: page.hasMore,
      };
    },
    /** スレッドの返信を新しい順に（#137）。nextCursor は古い側の続き */
    async listRepliesLatest(
      parentMessageId: string,
      limit: number,
      cursor: CursorPayload | undefined,
      viewerId: string,
      nowMs: number = Date.now(),
    ) {
      const targetRoom = parentRoomOf(parentMessageId);
      const [readState, rows] = await db.batch([
        roomReadState(targetRoom, viewerId, nowMs),
        selectReplyWithAuthor()
          .where(
            and(
              eq(messages.parentMessageId, parentMessageId),
              roomReadableBy(targetRoom, viewerId),
              cursor === undefined
                ? undefined
                : afterCursor(
                    { sort: messages.id, id: messages.id },
                    cursor,
                    "desc",
                  ),
            ),
          )
          .orderBy(desc(messages.id))
          .limit(limit + 1),
      ]);
      const page = toPage(rows, limit, cursorFor);
      const ids = page.items.map((row) => row.id);
      const mentions = await loadMessageMentions(db, ids, viewerId);
      const reactions = await loadMessageReactions(db, ids, viewerId);
      const attachments = await loadMessageAttachments(db, ids, viewerId);
      return {
        readState: readState[0] ?? null,
        items: page.items.map((row) =>
          toItem(
            row,
            mentions.get(row.id) ?? [],
            reactions.get(row.id) ?? [],
            attachments.get(row.id) ?? [],
          ),
        ),
        nextCursor: page.nextCursor,
      };
    },
    /** スレッドの返信を ID 昇順で after より後（after は含まない。#137） */
    async listRepliesAfter(
      parentMessageId: string,
      after: string,
      limit: number,
      viewerId: string,
      nowMs: number = Date.now(),
    ) {
      const targetRoom = parentRoomOf(parentMessageId);
      const [readState, rows] = await db.batch([
        roomReadState(targetRoom, viewerId, nowMs),
        selectReplyWithAuthor()
          .where(
            and(
              eq(messages.parentMessageId, parentMessageId),
              roomReadableBy(targetRoom, viewerId),
              afterId(messages.id, after),
            ),
          )
          .orderBy(asc(messages.id))
          .limit(limit + 1),
      ]);
      const page = toAfterIdPage(rows, limit);
      const ids = page.items.map((row) => row.id);
      const mentions = await loadMessageMentions(db, ids, viewerId);
      const reactions = await loadMessageReactions(db, ids, viewerId);
      const attachments = await loadMessageAttachments(db, ids, viewerId);
      return {
        readState: readState[0] ?? null,
        items: page.items.map((row) =>
          toItem(
            row,
            mentions.get(row.id) ?? [],
            reactions.get(row.id) ?? [],
            attachments.get(row.id) ?? [],
          ),
        ),
        hasMore: page.hasMore,
      };
    },
    /**
     * 次のすべてを満たすときだけ1行を挿入し、挿入した行数（1 か 0）を返す。確認から書き込みまでに状態が変わっても条件を破る行を残さない。
     * ① ID が部屋の最大より大きい ② チャンネルが未アーカイブ ③ 投稿者が今も有効な参加者（channel-member.sql の activeChannelMember）・案件専用チャンネルなら案件が進行中（#148）
     * ④ お知らせ専用なら、投稿者がそのチャンネルの部署のオーナーか全体管理者
     * ⑤ 部署に属するチャンネルなら、その部署が有効
     * ①のほかは、チャンネルなら②〜⑤、DM なら「投稿者が当事者で、当事者に無効な社員がいない」（DM の権限 perm.dm.message.send は固定ロールがすべて持つため、ここには入れず Service が確かめる）
     * 添付（attachmentIds）は同じ batch で結び付け、合わなければ AttachmentBindError を投げる（メッセージは作られない）
     * ④の規則は channel-member.sql.ts の announcementPostable（添付の登録と共通）
     */
    async insertIfOrdered(input: MessageInsert): Promise<number> {
      assertBodyOrAttachments(input.body, input.attachmentIds);
      const postable = channelPostable(input.roomId, input.senderId);
      const share = input.decisionShare;
      // 決定共有（#564）：案件の部屋で進行中、かつ同じ操作の受付がまだ無いときだけ挿入する
      const shareCondition =
        share === undefined
          ? sql``
          : sql`AND ${activeCaseRoom(sql`${input.roomId}`)} AND ${decisionShareUnclaimed(input.senderId, share.operationKey)}`;
      const owned = {
        messageId: input.id,
        roomId: input.roomId,
        senderId: input.senderId,
      };
      const directPostable = sql`(
        EXISTS (SELECT 1 FROM conversation_members WHERE conversation_id = ${input.roomId} AND user_id = ${input.senderId})
        AND NOT EXISTS (SELECT 1 FROM conversation_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ${input.roomId} AND u.is_active = 0))`;
      // 末尾の NULL は edited_at・deleted_at・deleted_by・parent_message_id（Drizzle は挿入先に全列を並べるため、列数と順を合わせる）
      try {
        const [insert] = await db.batch([
          db.insert(messages).select(sql`
            SELECT ${input.id}, ${input.roomId}, ${input.senderId}, ${input.senderDisplayName}, ${input.body},
              ${input.createdAt ?? sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`},
              NULL, NULL, NULL, NULL
            WHERE NOT EXISTS (SELECT 1 FROM messages WHERE room_id = ${input.roomId} AND id >= ${input.id})
              AND (${postable} OR ${directPostable}) ${shareCondition}`),
          guardInsertedMessage(db, input.roomId),
          insertMessageMentions(db, {
            messageId: input.id,
            roomId: input.roomId,
            mentions: input.mentions ?? [],
          }),
          insertMentionNotifications(db, {
            messageId: input.id,
            roomId: input.roomId,
            senderId: input.senderId,
            mentions: input.mentions ?? [],
          }),
          ...bindAttachments(db, {
            messageId: input.id,
            roomId: input.roomId,
            uploaderId: input.senderId,
            threadParentId: null,
            attachmentIds: input.attachmentIds ?? [],
          }),
          // 決定共有の受付と、そのガード（#564）。ガードは受付の挿入の直後（間に挟まない）
          ...(share === undefined
            ? []
            : [
                insertDecisionShareReceipt(db, { ...owned, share }),
                guardDecisionShareReceipt(db, owned),
              ]),
          // 検索の索引（#155）。ガードの後ろ・batch の末尾に置く（ガードは直前の文の changes() を見るため、間に挟まない）
          ...syncMessageIndexStatements(db, {
            messageId: input.id,
            sourceBody: input.body,
          }),
          ...syncAttachmentIndexStatements(db, input.id),
        ]);
        return insert.meta.changes;
      } catch (error) {
        const bindError = translateAttachmentBindError(error);
        if (bindError instanceof AttachmentBindError) throw bindError;
        const translated = translateMessageInsertError(error);
        if (translated instanceof MessageInsertGuardError) return 0;
        throw share === undefined
          ? translated
          : translateDecisionShareError(translated);
      }
    },
    /**
     * 決定共有の受付の照合（#564）。要求先の部屋の今の投稿資格（channelPostable ＋ 案件が進行中）と、同じ送信者・同じ番号の受付を1つの SQL で読む。
     * 書き込みはしない（再到着で先行の投稿を返すときに、本文・削除の状態・索引を変えないため）
     */
    async findDecisionShareReceipt(input: {
      roomId: string;
      senderId: string;
      operationKey: string;
    }): Promise<DecisionShareReceipt> {
      const row = await db.get<UncheckedReceiptRow | undefined>(
        readDecisionShareReceipt({
          ...input,
          channelPostable: channelPostable(input.roomId, input.senderId),
        }),
      );
      return toDecisionShareReceipt(row);
    },
    /**
     * リアクションを付ける（条件は message-reactions.sql.ts の reactable・上限20種類・重複）。追加した行数（1 か 0）と、同じ batch で読んだ最新の集計を返す。
     * 条件が崩れていれば 0 と []。0行の原因は Service が読み直して分ける。
     */
    addReactionIfReactable: (
      input: Parameters<typeof addReactionIfReactable>[1],
    ) => addReactionIfReactable(db, input),
    /** 本人のリアクションを取り消す。結果の形は addReactionIfReactable と同じ */
    removeReactionIfReactable: (
      input: Parameters<typeof removeReactionIfReactable>[1],
    ) => removeReactionIfReactable(db, input),
    /**
     * 0行の原因を分けるための読み直し。reactable の条件を満たすときだけ集計（付いていなければ []）を返し、満たさなければ null
     * （付けた人の名前を、条件の外へ返さない）。reactedByMe は userId から決まる。
     */
    loadReactions: (messageId: string, userId: string) =>
      loadReactionsIfReactable(db, messageId, userId),
    /** 結び付けが取り消された原因を分けるための、添付の読み直し（#140） */
    findAttachmentsForBinding: (attachmentIds: readonly string[]) =>
      findForBinding(db, attachmentIds),
    /** 返信の条件付きの INSERT（条件は reply-insert.sql.ts）。挿入した行数（1 か 0）を返す。添付の結び付けが合わなければ AttachmentBindError */
    insertReplyIfOrdered: (input: Parameters<typeof insertReplyIfOrdered>[1]) =>
      insertReplyIfOrdered(db, input),
  };
}

export type MessageRepository = ReturnType<typeof createMessageRepository>;

/** Repository を使う間だけ DB につなぐ */
export function withMessages<T>(
  env: Env,
  run: (repository: MessageRepository) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createMessageRepository(db)));
}
