// DAO：アーカイブ前の呼びかけ（#501 PR-B2。C-239・C-249・ADR-0054）。表は channel_close_calls（待機1回ごとに1行）。
// 時刻はアプリの時計のミリ秒で、期限・下限（expiresAtMs・staleBeforeMs）は Service が決めて渡す（ここでは時計も定数も使わない）。
// 依存の向きは message.repository.ts → channel-close-call.sql.ts → channel-composer.sql.ts → channel-manage.sql.ts。
// channel-manage.sql.ts からはこのファイルを参照しない（アーカイブで待機を停止にする文は channel-manage.sql.ts の中に書く）。
import { and, eq, lte, sql, type SQL } from "drizzle-orm";
import { channelCloseCalls } from "../../db/schema";
import { auditLogInsert } from "./audit-log.repository";
import {
  composerEligibleSql,
  composerManagerSql,
} from "./channel-composer.sql";
import type { Database } from "./database";

type CloseCallKey = {
  channelId: string;
  actorId: string;
  waitId: string;
};

export type CloseCallStartInput = CloseCallKey & {
  /** 監査の trace_id */
  traceId: string;
  /** 印を出す期限（Service が now + 30秒 で決める） */
  expiresAtMs: number;
  /** この時刻以前の行（停止の時刻・期限）を消す（Service が now − 10分 で決める） */
  staleBeforeMs: number;
};

export type CloseCallStopInput = CloseCallKey & {
  traceId: string;
  /** 停止の時刻（停止した行の expires_at_ms に入れ直し、ここから10分残す） */
  nowMs: number;
  staleBeforeMs: number;
};

/** そのチャンネルの古い行を消す。管理の資格がある時だけ（資格のない人の要求で、ほかの人の行を消さない） */
function staleCleanup(
  db: Database,
  input: { channelId: string; staleBeforeMs: number },
  manage: SQL,
) {
  return db
    .delete(channelCloseCalls)
    .where(
      and(
        eq(channelCloseCalls.channelId, input.channelId),
        lte(channelCloseCalls.expiresAtMs, input.staleBeforeMs),
        manage,
      ),
    );
}

/** この回の行（stopped の条件を足して使う） */
function waitRowSql(input: CloseCallKey, extra: SQL = sql``): SQL {
  return sql`SELECT 1 FROM channel_close_calls
    WHERE channel_id = ${input.channelId} AND called_by = ${input.actorId} AND wait_id = ${input.waitId}${extra}`;
}

function closeCallAudit(
  db: Database,
  input: CloseCallKey & { traceId: string },
  active: boolean,
  onlyWhen: SQL,
) {
  return auditLogInsert(
    db,
    {
      actorId: input.actorId,
      action: "channel.close_call",
      targetType: "channel",
      targetId: input.channelId,
      result: "success",
      traceId: input.traceId,
      // 待機の識別子・タブ・本文は入れない
      detail: { active },
    },
    { onlyWhen },
  );
}

/**
 * 開始・延長の3文（1つの db.batch で実行する）。3文目が行を返したか（RETURNING）が「採用したか」。
 * 順は掃除 → 監査 → 書き込み：監査と書き込みが、同じ「掃除の後の行」を見る（掃除で消えた回への延長は、新しい回として監査が1件増える）。
 * 1文目：下限以前の行を消す。2文目：掃除の後にこの回の行がなく、管理の資格がある時だけ開始の監査（延長・停止済みの回の再送では書かない）。
 * 3文目：資格がある時だけ、行を入れるか延ばす。
 *   ON CONFLICT DO UPDATE … WHERE は意図した条件：停止した回は延ばさない（停止から10分の間に届く同じ回の開始・延長を断る）。
 *   期限は保存済みと今回の大きい方を残す（遅れて書かれた古い延長で期限を縮めない）。停止していなければ期限が変わらなくても更新は行われ、行を返す
 */
export function closeCallStartStatements(
  db: Database,
  input: CloseCallStartInput,
) {
  const manage = composerManagerSql(input.channelId, input.actorId);
  return [
    staleCleanup(db, input, manage),
    closeCallAudit(
      db,
      input,
      true,
      sql`NOT EXISTS (${waitRowSql(input)}) AND ${manage}`,
    ),
    db
      .insert(channelCloseCalls)
      .select(
        sql`SELECT ${input.channelId}, ${input.actorId}, ${input.waitId}, ${input.expiresAtMs}, 0
          WHERE ${manage}`,
      )
      .onConflictDoUpdate({
        target: [
          channelCloseCalls.channelId,
          channelCloseCalls.calledBy,
          channelCloseCalls.waitId,
        ],
        set: {
          expiresAtMs: sql`max(${channelCloseCalls.expiresAtMs}, excluded.expires_at_ms)`,
        },
        setWhere: sql`${channelCloseCalls.stopped} = 0`,
      })
      .returning({ waitId: channelCloseCalls.waitId }),
  ] as const;
}

/**
 * 停止の3文（1つの db.batch で実行する）。2文目が行を返したか（RETURNING）が「停止を書いたか」。
 * 順は監査 → 書き込み → 掃除：監査は掃除の前の行で判定し、掃除は今止めた行（expires_at_ms = 停止の時刻）を消さない。
 * 1文目：この回が停止していない行として在り、管理の資格がある時だけ停止の監査。
 * 2文目：資格がある時だけ、行を停止にして停止の時刻を入れ直す。行がなければ停止済みの行を作る（後から届く開始・延長を断るため）。
 *   ON CONFLICT DO UPDATE … WHERE は意図した条件：停止済みの回の停止の時刻は変えない（10分の起点を延ばさない）。
 * 3文目：開始と同じ掃除（開始が届かず停止だけが届く場合に、停止の行が増え続けないように）
 */
export function closeCallStopStatements(
  db: Database,
  input: CloseCallStopInput,
) {
  const manage = composerManagerSql(input.channelId, input.actorId);
  return [
    closeCallAudit(
      db,
      input,
      false,
      sql`EXISTS (${waitRowSql(input, sql` AND stopped = 0`)}) AND ${manage}`,
    ),
    db
      .insert(channelCloseCalls)
      .select(
        sql`SELECT ${input.channelId}, ${input.actorId}, ${input.waitId}, ${input.nowMs}, 1
          WHERE ${manage}`,
      )
      .onConflictDoUpdate({
        target: [
          channelCloseCalls.channelId,
          channelCloseCalls.calledBy,
          channelCloseCalls.waitId,
        ],
        set: {
          stopped: sql`1`,
          expiresAtMs: sql`excluded.expires_at_ms`,
        },
        setWhere: sql`${channelCloseCalls.stopped} = 0`,
      })
      .returning({ waitId: channelCloseCalls.waitId }),
    staleCleanup(db, input, manage),
  ] as const;
}

/**
 * 一覧の印（EP-1-01・EP-1-07 の closeCall）の条件。表示の制御だけで、認可には使わない。
 * 1つ目：ほかの人の有効な待機（停止していない・期限内）があり、その人が今も管理できる（オーナーを外された・無効化された・部署が変わって管理できなくなった人の回は数えない。
 *   そうした待機が1つも残らなければ印は消える。同じ管理者のほかの画面の待機や、ほかの管理者の待機が残れば、2つ目・3つ目も満たす見る人に出る）。
 * 2つ目：見ている人に、今も管理できる人としての有効な待機がない（待っている管理者には出さない。管理できなくなった人の待機は隠す理由にしない）。
 * 3つ目：見ている人が、今書き込める参加者。
 * 通常のチャンネル・アーカイブされていない・削除中でないことは、composerManagerSql・composerEligibleSql の中で確かめる。
 * 部屋は SQL の式で渡す（返信の一覧では親の部屋の副問い合わせ）
 */
export function closeCallVisibleSql(
  roomId: SQL,
  viewerId: string,
  nowMs: number,
): SQL {
  return sql`EXISTS (SELECT 1 FROM channel_close_calls k
      WHERE k.channel_id = ${roomId} AND k.stopped = 0 AND k.expires_at_ms > ${nowMs}
        AND k.called_by <> ${viewerId}
        AND ${composerManagerSql(sql`k.channel_id`, sql`k.called_by`)})
    AND NOT EXISTS (SELECT 1 FROM channel_close_calls m
      WHERE m.channel_id = ${roomId} AND m.called_by = ${viewerId}
        AND m.stopped = 0 AND m.expires_at_ms > ${nowMs}
        AND ${composerManagerSql(sql`m.channel_id`, viewerId)})
    AND ${composerEligibleSql(roomId, viewerId)}`;
}
