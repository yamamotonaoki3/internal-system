// 投稿済みの添付は、投稿が削除されず部屋を読めるときだけ配信する（#499）。
// 未投稿の添付を配信できるのは、従来の部屋の条件を満たすアップロード本人。削除の判定にも従来の条件を使う。
// 削除済みの添付（deleted_at が入った行。#270）は、未投稿・投稿済みを問わず見えない。
// 見えない添付は、存在しない添付と区別しない（呼び出し側が同じ 404 にする）。
// 削除済みの添付を出さない条件（a.deleted_at IS NULL）は、次の7か所にある。message_attachments を読む処理を足すときも、同じ条件を足す。
//   1 ここ（attachmentReadable は配信、attachmentVisible は削除・案件の添付の公開範囲の変更）
//   2 attachment.repository.ts の loadMessageAttachments（一覧・1件・スレッドの親と返信・スレッド一覧）
//   3 case-attachment.repository.ts の listCaseAttachments（案件の添付の一覧）
//   4 case-attachment.repository.ts の公開範囲の変更（このファイルの条件を通す）
//   5 search-index.sql.ts の staleAttachmentDocuments・syncAttachmentIndexStatements（索引）
//   6 search.repository.ts の添付の行の結合（索引が遅れても出さない）
//   7 backend/db/seeds/cleanup.sql（テストの後始末。削除済みの行も同じ条件で消す）
import { sql, type SQL } from "drizzle-orm";
import { messageAttachments } from "../../db/schema";
import { roomReadableBy, roomViewableBy } from "./room-visibility.sql";

function attachmentAccess(viewerId: string, postedRoom: SQL): SQL {
  const a = messageAttachments;
  return sql`(
    ${a.deletedAt} IS NULL
    AND (
      (${a.messageId} IS NOT NULL AND ${postedRoom} AND EXISTS (
        SELECT 1 FROM messages m
        WHERE m.id = ${a.messageId} AND m.room_id = ${a.roomId} AND m.deleted_at IS NULL))
      OR (${a.messageId} IS NULL AND ${a.uploaderId} = ${viewerId}
        AND ${roomViewableBy(sql`${a.roomId}`, viewerId)})))`;
}

export function attachmentVisible(viewerId: string): SQL {
  return attachmentAccess(
    viewerId,
    roomViewableBy(sql`${messageAttachments.roomId}`, viewerId),
  );
}

export function attachmentReadable(viewerId: string): SQL {
  return attachmentAccess(
    viewerId,
    roomReadableBy(sql`${messageAttachments.roomId}`, viewerId),
  );
}
