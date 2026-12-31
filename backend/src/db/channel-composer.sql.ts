// DAO：書き込み中の報告と人数（#501。C-249・ADR-0052）。表は channel_composers（タブごとに1行）。
// 時刻はアプリの時計のミリ秒で、下限（staleBeforeMs・countedAfterMs）は Service が決めて渡す（ここでは時計も定数も使わない）。
// 依存の向きは channel-composer.sql.ts → channel-manage.sql.ts・channel-member.sql.ts・department-writable.sql.ts・channel-purge.sql.ts。
// channel-manage.sql.ts からはこのファイルを参照しない（アーカイブで行を終了にする文は channel-manage.sql.ts の中に書く）。
import { and, eq, lte, sql, type SQL } from "drizzle-orm";
import { channelComposers } from "../../db/schema";
import { channelManagerSql } from "./channel-manage.sql";
import { activeChannelMember } from "./channel-member.sql";
import { channelPurgingSql } from "./channel-purge.sql";
import type { Database } from "./database";
import { departmentWritable } from "./department-writable.sql";

/**
 * 報告できる人（数えられる人）であること：通常のチャンネルで、アーカイブ・削除中でなく、本人が有効な参加者で、部署が有効（会社直属を含む）。
 * 投稿・返信・編集に共通の条件。requirePostable は使わない（お知らせ専用の投稿権限を見るので欄ごとに資格が食い違い、10秒ごとの読み取りも増えるため）。
 * チャンネル・利用者は値でも SQL の式（外側の表の列）でも渡せる。内側の別名は c（channels）
 */
export function composerEligibleSql(
  channelId: string | SQL,
  userId: string | SQL,
): SQL {
  return sql`EXISTS (SELECT 1 FROM channels c
    WHERE c.room_id = ${channelId} AND c.purpose = 'normal' AND c.deleted_at IS NULL
      AND NOT ${channelPurgingSql(sql`c.room_id`)}
      AND ${activeChannelMember(sql`c.room_id`, userId)}
      AND ${departmentWritable(sql`c.department_id`)})`;
}

/**
 * 人数を見られる人であること：既存のアーカイブと同じ管理の資格（channelManagerSql）で、通常のチャンネルが、アーカイブ・削除中でない。
 * チャンネル・操作者は値でも SQL の式（外側の表の列。#501 PR-B2 の印で呼びかけた人を確かめる）でも渡せる。部署の有効性は見ない（既存の管理の規則）
 */
export function composerManagerSql(
  channelId: string | SQL,
  actorId: string | SQL,
): SQL {
  return sql`EXISTS (SELECT 1 FROM channels c
    WHERE c.room_id = ${channelId} AND c.purpose = 'normal' AND c.deleted_at IS NULL
      AND NOT ${channelPurgingSql(sql`c.room_id`)}
      AND ${channelManagerSql(actorId)})`;
}

export type ComposerState = "composing" | "ended";

export type ComposerReportInput = {
  channelId: string;
  userId: string;
  tabId: string;
  seq: number;
  state: ComposerState;
  /** 採用する報告の時刻 */
  nowMs: number;
  /** この時刻以前に報告された行を消す（Service が now − 10分 で決める） */
  staleBeforeMs: number;
};

/**
 * 報告の2文（1つの db.batch で実行する）。2文目の変更行数（1 か 0）が「採用したか」。
 * 1文目：そのチャンネルの古い行を消す。報告の資格がある時だけ（資格のない人の要求で、ほかの人の行を消さない）。
 * 2文目：資格がある時だけ、タブの行を入れるか、番号が進んだ時だけ更新する。
 *   ON CONFLICT DO UPDATE … WHERE は意図した条件：同じ番号・古い番号の再送では書かない（期限を延ばさず、遅れて届いた古い状態で上書きしない）。
 *   終了の報告も、行がなければ「終了」の行として入れる（後から古い入力中が届いても番号で断るため）。
 *   資格の確認と書き込みが1文なので、確かめた後にアーカイブ・退出・無効化が確定しても、新しく数えられる行はできない
 */
export function composerReportStatements(
  db: Database,
  input: ComposerReportInput,
) {
  const eligible = composerEligibleSql(input.channelId, input.userId);
  return [
    db
      .delete(channelComposers)
      .where(
        and(
          eq(channelComposers.channelId, input.channelId),
          lte(channelComposers.reportedAtMs, input.staleBeforeMs),
          eligible,
        ),
      ),
    db
      .insert(channelComposers)
      .select(
        sql`SELECT ${input.channelId}, ${input.userId}, ${input.tabId}, ${input.seq}, ${input.state}, ${input.nowMs}
          WHERE ${eligible}`,
      )
      .onConflictDoUpdate({
        target: [
          channelComposers.channelId,
          channelComposers.userId,
          channelComposers.tabId,
        ],
        set: {
          seq: sql`excluded.seq`,
          state: sql`excluded.state`,
          reportedAtMs: sql`excluded.reported_at_ms`,
        },
        setWhere: sql`excluded.seq > ${channelComposers.seq}`,
      }),
  ] as const;
}

/** 報告の資格の読み直し（報告が0行だったときに、同じ番号・古い番号か、資格がないかを分ける） */
export function composerEligibleQuery(channelId: string, userId: string): SQL {
  return sql`SELECT ${composerEligibleSql(channelId, userId)} AS eligible`;
}

/**
 * 人数の1文。管理の資格がなければ NULL。
 * 数えるのは、入力中で、countedAfterMs より後に採用した報告があり（now − 30秒。29,999 ミリ秒前までは数え、30,000 ミリ秒前は数えない）、
 * 操作者本人でなく（本人の決定2）、数える時点で報告の資格がある人の、異なる利用者の数（同じ人の別タブは1人）
 */
export function composerCountQuery(input: {
  channelId: string;
  actorId: string;
  countedAfterMs: number;
}): SQL {
  return sql`SELECT CASE WHEN ${composerManagerSql(input.channelId, input.actorId)}
    THEN (SELECT COUNT(DISTINCT k.user_id) FROM channel_composers k
      WHERE k.channel_id = ${input.channelId} AND k.state = 'composing'
        AND k.reported_at_ms > ${input.countedAfterMs}
        AND k.user_id <> ${input.actorId}
        AND ${composerEligibleSql(sql`k.channel_id`, sql`k.user_id`)})
    END AS count`;
}
