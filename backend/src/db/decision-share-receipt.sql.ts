// 決定共有の受付（#564。表 decision_share_receipts）の SQL の部品と、保存の batch のエラーの見分け。
// 受付は、共有の1回の操作の番号（operation_key）と、その操作で保存した投稿を1対1で結ぶ。投稿と同じ batch で書き、途中で失敗すれば全体が取り消される。
// batch の中の順（message.repository.ts の insertIfOrdered）：投稿の挿入 → 投稿のガード → メンション・通知・添付（番号付きは空）→ 受付の挿入 → 受付のガード → 検索の索引。
// ガードは直前の文の changes() を見るため、受付の挿入と受付のガードの間に文を挟まない。
import { and, eq, sql, type SQL } from "drizzle-orm";
import { decisionShareReceipts, messages } from "../../db/schema";
import type { Database } from "./database";

export type DecisionShareInsert = {
  operationKey: string;
  /** 初回に受け付けた本文の SHA-256（16進） */
  bodyDigest: string;
};

/** 投稿の挿入の条件に足す：同じ送信者・同じ番号の受付がまだ無い */
export function decisionShareUnclaimed(
  senderId: string,
  operationKey: string,
): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM decision_share_receipts r WHERE r.sender_id = ${senderId} AND r.operation_key = ${operationKey})`;
}

/** 投稿の挿入の条件に足す：部屋が案件の部屋で、案件が進行中（caseRoomOpen は案件でない部屋でも真のため、番号付きだけ別に確かめる） */
export function activeCaseRoom(roomId: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM cases k WHERE k.channel_id = ${roomId} AND k.status = 'active')`;
}

/** 受付の挿入。今回の投稿の行（ID・部屋・送信者が一致）があるときだけ書く（部屋が消えて投稿が0件のときに、孤立した受付を作らない） */
export function insertDecisionShareReceipt(
  db: Database,
  input: {
    messageId: string;
    roomId: string;
    senderId: string;
    share: DecisionShareInsert;
  },
) {
  return db.insert(decisionShareReceipts).select(sql`
    SELECT m.sender_id, ${input.share.operationKey}, m.id, ${input.share.bodyDigest}, m.created_at
    FROM messages m
    WHERE m.id = ${input.messageId} AND m.room_id = ${input.roomId} AND m.sender_id = ${input.senderId}`);
}

/**
 * 受付のガード。直前の受付の挿入が1件でなければ、今回の投稿の行の sender_display_name の NOT NULL の違反で batch 全体を取り消す。
 * 投稿の行が無い（投稿の挿入が0件）ときは0行の更新で何もしない。同じ値を書くだけで、トリガーは無いため副作用は無い。
 * 投稿のガード（rooms.kind）・添付の結び付け（messages.room_id）と違う列で失敗させ、エラーを取り違えない。
 */
export function guardDecisionShareReceipt(
  db: Database,
  input: { messageId: string; roomId: string; senderId: string },
) {
  return db
    .update(messages)
    .set({
      senderDisplayName: sql`CASE WHEN changes() = 1 THEN ${messages.senderDisplayName} ELSE NULL END`,
    })
    .where(
      and(
        eq(messages.id, input.messageId),
        eq(messages.roomId, input.roomId),
        eq(messages.senderId, input.senderId),
      ),
    );
}

export type DecisionShareReceiptRow = {
  /** 要求先の部屋の今の投稿資格（SQL で確かめられる事実だけ。ロールの権限は Service が確かめる） */
  postable: number;
  messageId: string | null;
  roomId: string | null;
  createdAt: string | null;
  bodyDigest: string | null;
};

/**
 * 要求先の部屋の今の投稿資格と、同じ送信者・同じ番号の受付（あれば先行の投稿の部屋・時刻・本文の要約）を、1つの SQL で読む。
 * channelPostable は insertIfOrdered と同じ部品（定義を二重に持たない）。
 */
export function readDecisionShareReceipt(input: {
  roomId: string;
  senderId: string;
  operationKey: string;
  channelPostable: SQL;
}): SQL {
  return sql`SELECT
      (${input.channelPostable} AND ${activeCaseRoom(sql`${input.roomId}`)}) AS postable,
      r.message_id AS messageId, m.room_id AS roomId, m.created_at AS createdAt, r.body_digest AS bodyDigest
    FROM (SELECT 1) one
    LEFT JOIN decision_share_receipts r ON r.sender_id = ${input.senderId} AND r.operation_key = ${input.operationKey}
    LEFT JOIN messages m ON m.id = r.message_id`;
}

/** 受付の複合の一意（sender_id, operation_key）の違反。同じ操作の別の要求が先に保存した。Service が受付を読み直して照合する */
export class DecisionShareReceiptConflictError extends Error {
  constructor(options: { cause: unknown }) {
    super("決定共有の同じ操作が先に保存されました", options);
    this.name = "DecisionShareReceiptConflictError";
  }
}

/** 投稿の行があるのに受付を書けなかった（受付のガードの失敗）。投稿だけが残らないよう全体は取り消されている。500 として上へ伝える */
export class DecisionShareReceiptGuardError extends Error {
  constructor(options: { cause: unknown }) {
    super("決定共有の受付を書けませんでした", options);
    this.name = "DecisionShareReceiptGuardError";
  }
}

const RECEIPT_CONFLICT =
  /^(?:D1_ERROR: )?UNIQUE constraint failed: decision_share_receipts\.sender_id, decision_share_receipts\.operation_key(?:$|:)/i;
const RECEIPT_GUARD =
  /^(?:D1_ERROR: )?NOT NULL constraint failed: messages\.sender_display_name(?:$|:)/i;

/**
 * 原因を最大5段たどり、受付の複合の一意の違反と受付のガードの失敗だけを専用の型に変える。
 * 受付の単独の一意（message_id）・messages の主キーの衝突・未知のエラーは、そのまま返す（受付の競合と取り違えない）
 */
export function translateDecisionShareError(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (RECEIPT_CONFLICT.test(current.message))
      return new DecisionShareReceiptConflictError({ cause: error });
    if (RECEIPT_GUARD.test(current.message))
      return new DecisionShareReceiptGuardError({ cause: error });
    current = current.cause;
  }
  return error;
}
