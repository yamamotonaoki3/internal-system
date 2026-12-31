// 案件のアーカイブ（#151 の 151-b。EP-5-21）の書き込みの文。
// 1つの db.batch の順：(0) 前提の確認 → (1) 監査 → (2) 通知 → (3) アーカイブの記録 → (4) 部屋の UPDATE（変えた行を返す）。
// 前提の確認は #196 の方式（cases.version を「そのままか NULL」にし、崩れていれば NOT NULL 違反で batch 全体を取り消す）。
// 前提：案件があり、部屋が案件専用チャンネルで、アーカイブ中でも物理削除の最中でもなく、操作者が管理の資格（有効な全体管理者・担当部署のオーナー）を持つ。
// 宛先（有効な参加者で操作者以外）が、読んだ集合と同じであることも前提に加える。再認証は DB の行でないので入れない。
// 監査・通知・記録・UPDATE の文にも同じ前提（宛先を除く）を付ける：前提が崩れて先頭の確認が働かない場合でも、それらだけが残らないようにする。
import { and, sql, type SQL } from "drizzle-orm";
import { channelArchiveEvents, channels } from "../../db/schema";
import { auditLogInsert } from "./audit-log.repository";
import { canManageSql } from "./case-access.sql";
import { assertStatement } from "./case.repository";
import { archiveNotificationInsert } from "./channel-manage.sql";
import { recipientsUnchanged } from "./channel-member.sql";
import { channelPurgingSql } from "./channel-purge.sql";
import type { Database } from "./database";

export type CaseArchiveInput = {
  caseId: string;
  roomId: string;
  actorId: string;
  reason: string | null;
  /** この回のアーカイブの記録の ID（通知の target_id にも使う） */
  eventId: string;
  recipientIds: readonly string[];
  traceId: string;
};

/** 案件（別名 ak）があり、部屋（別名 ac）が使用中の案件専用チャンネルで、操作者が管理の資格を持つこと */
function archivable(input: { caseId: string; actorId: string }): SQL {
  return sql`EXISTS (SELECT 1 FROM cases ak JOIN channels ac ON ac.room_id = ak.channel_id
    WHERE ak.id = ${input.caseId} AND ac.purpose = 'case' AND ac.deleted_at IS NULL
      AND NOT ${channelPurgingSql(sql`ac.room_id`)}
      AND ${canManageSql(input.actorId, sql`ak.id`)})`;
}

export function caseArchiveStatements(
  db: Database,
  input: CaseArchiveInput & { now: string },
) {
  const condition = archivable(input);
  const prerequisite = sql`${condition} AND ${recipientsUnchanged(input.roomId, input.actorId, input.recipientIds)}`;
  return [
    assertStatement(db, input.caseId, prerequisite),
    auditLogInsert(
      db,
      {
        actorId: input.actorId,
        action: "case.archive",
        targetType: "case",
        targetId: input.caseId,
        result: "success",
        traceId: input.traceId,
        // 理由の文は入れない（自由な文を監査に残さない）
        detail: { hasReason: input.reason !== null },
      },
      { onlyWhen: condition },
    ),
    archiveNotificationInsert(db, input, "case.archived", condition),
    db.insert(channelArchiveEvents).select(sql`
      SELECT ${input.eventId}, ${input.roomId}, ${input.actorId}, ${input.now}, ${input.reason}, NULL, NULL
      WHERE ${condition}`),
    db
      .update(channels)
      .set({
        deletedAt: input.now,
        deletedBy: input.actorId,
        version: sql`${channels.version} + 1`,
        updatedAt: input.now,
      })
      .where(and(sql`${channels.roomId} = ${input.roomId}`, condition))
      .returning({ id: channels.roomId }),
  ] as const;
}
