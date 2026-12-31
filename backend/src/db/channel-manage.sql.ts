// チャンネルの管理（#143。名前・説明の変更、アーカイブ・復元）の書き込みの文。
// 1つの db.batch の順：(0) 前提の確認 → (1) 監査 → (2) 通知・アーカイブの記録 → (3) チャンネルの UPDATE。
// アーカイブだけは (2) の後・(3) の前に、書き込み中の報告（#501）の入力中の行を終了にする文と、アーカイブ前の呼びかけ（#501 PR-B2）の待機を停止にする文を置く
// （後ろだと deleted_at IS NULL が偽になり何も変わらない）。
// 前提の確認（#196 の方式）は channels.version を「そのままか NULL」にする UPDATE で、条件が崩れていれば NOT NULL 違反で batch 全体を取り消す。
// 条件は Service の最初の判定のうち DB の行で決まるもの（状態・種類・操作者が有効・管理できる人・版・宛先の集合）をすべて含む。再認証は DB の行でないので入れない。
// 監査・通知・記録の文にも同じ条件を付ける：チャンネルの行が消えた場合、先頭の UPDATE は0行で失敗しないため、それらだけが残るのを防ぐ。
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import {
  channelArchiveEvents,
  channelCloseCalls,
  channelComposers,
  channels,
  notifications,
} from "../../db/schema";
import { ROLE_IDS } from "../lib/permissions";
import { newUlid } from "../lib/ulid";
import { auditLogInsert } from "./audit-log.repository";
import { recipientsUnchanged } from "./channel-member.sql";
import { channelPurgingSql } from "./channel-purge.sql";
import type { Database } from "./database";

/**
 * 操作者が有効で、チャンネル（別名 c）を管理できる人であること：会社範囲の全体管理者か、チャンネルの部署のオーナー。
 * 会社直属（department_id が NULL）は全体管理者だけ。resolvePermissions の perm.channel.edit・perm.channel.delete と同じ規則を SQL で書いたもの（二重定義）。
 * 全組の一致は channel-manage.db.test.ts で固定している。部署の有効性は見ない（D-3）。
 * 操作者は値でも SQL の式（外側の表の列。#501 PR-B2 の呼びかけた人 k.called_by）でも渡せる。内側の別名は a・r
 */
export function channelManagerSql(actorId: string | SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM users a WHERE a.id = ${actorId} AND a.is_active = 1)
    AND EXISTS (SELECT 1 FROM user_role_assignments r
      WHERE r.user_id = ${actorId}
        AND ((r.role_id = ${ROLE_IDS.globalAdmin} AND r.scope_type = 'company')
          OR (r.role_id = ${ROLE_IDS.owner} AND r.scope_type = 'department'
            AND c.department_id IS NOT NULL AND r.department_id = c.department_id)))`;
}

/** チャンネル（別名 c）の行があり、版が一致し、状態・種類の条件と管理できる人の条件を満たすこと */
function channelMatches(
  input: { roomId: string; actorId: string; version: number },
  state: SQL,
): SQL {
  return sql`EXISTS (SELECT 1 FROM channels c
    WHERE c.room_id = ${input.roomId} AND c.version = ${input.version}
      AND ${state} AND ${channelManagerSql(input.actorId)})`;
}

/**
 * アーカイブ・復元の通知を、宛先の人数によらず1文で作る（ID と宛先の組を JSON の値1つで渡し、json_each で展開する）。
 * 列は notifications の定義の順（id, user_id, kind, room_id, message_id, target_id, created_at, read_at）
 */
export function archiveNotificationInsert(
  db: Database,
  input: { roomId: string; eventId: string; recipientIds: readonly string[] },
  kind: "channel.archived" | "channel.restored" | "case.archived",
  onlyWhen: SQL,
) {
  const rows = [...new Set(input.recipientIds)].map((userId) => [
    newUlid(),
    userId,
  ]);
  return db.insert(notifications).select(sql`
    SELECT json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), ${kind}, ${input.roomId}, NULL, ${input.eventId},
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL
    FROM json_each(${JSON.stringify(rows)}) j
    WHERE ${onlyWhen}`);
}

function assertStatement(db: Database, roomId: string, condition: SQL) {
  return db
    .update(channels)
    .set({
      version: sql`CASE WHEN ${condition} THEN ${channels.version} ELSE NULL END`,
    })
    .where(eq(channels.roomId, roomId));
}

export type ChannelUpdateInput = {
  roomId: string;
  actorId: string;
  version: number;
  /** 整形済みの名前 */
  name?: string;
  description?: string;
  traceId: string;
};

export type ChannelArchiveInput = {
  roomId: string;
  actorId: string;
  version: number;
  reason: string | null;
  /** この回のアーカイブの記録の ID（通知の target_id にも使う） */
  eventId: string;
  recipientIds: readonly string[];
  traceId: string;
};

export type ChannelRestoreInput = {
  roomId: string;
  actorId: string;
  version: number;
  /** 開いているアーカイブの記録の ID（通知の target_id にも使う） */
  eventId: string;
  recipientIds: readonly string[];
  traceId: string;
};

/** 名前・説明の変更：前提の確認 → 監査 → UPDATE（変えた行を返す）。通知はしない（2-6 AC-5③） */
export function channelUpdateStatements(
  db: Database,
  input: ChannelUpdateInput & { nameKey?: string; now: string },
) {
  // 通常のチャンネルはアーカイブ中も編集できる。説明だけなら使用中の専用チャンネルも編集できる（C-239）。
  const state =
    input.name === undefined
      ? sql`(c.purpose = 'normal' OR (c.deleted_at IS NULL AND c.purpose <> 'case'))`
      : sql`c.purpose = 'normal'`;
  const condition = channelMatches(
    input,
    sql`${state} AND NOT ${channelPurgingSql(sql`c.room_id`)}`,
  );
  const fields = [
    ...(input.name === undefined ? [] : ["name"]),
    ...(input.description === undefined ? [] : ["description"]),
  ];
  return [
    assertStatement(db, input.roomId, condition),
    auditLogInsert(
      db,
      {
        actorId: input.actorId,
        action: "channel.update",
        targetType: "channel",
        targetId: input.roomId,
        result: "success",
        traceId: input.traceId,
        detail: { fields: fields.join(",") },
      },
      { onlyWhen: condition },
    ),
    db
      .update(channels)
      .set({
        ...(input.name === undefined
          ? {}
          : { name: input.name, nameNormalized: input.nameKey }),
        ...(input.description === undefined
          ? {}
          : { description: input.description }),
        version: sql`${channels.version} + 1`,
        updatedAt: input.now,
      })
      .where(and(eq(channels.roomId, input.roomId), condition))
      .returning({
        id: channels.roomId,
        name: channels.name,
        description: channels.description,
        version: channels.version,
        updatedAt: channels.updatedAt,
      }),
  ] as const;
}

/** アーカイブ：前提の確認 → 監査 → 通知 → 記録 → 書き込み中を終了 → 呼びかけを停止 → UPDATE（変えた行を返す） */
export function channelArchiveStatements(
  db: Database,
  input: ChannelArchiveInput & { now: string },
) {
  const state = sql`c.deleted_at IS NULL AND c.purpose = 'normal'`;
  const condition = channelMatches(input, state);
  const prerequisite = sql`${condition} AND ${recipientsUnchanged(input.roomId, input.actorId, input.recipientIds)}`;
  return [
    assertStatement(db, input.roomId, prerequisite),
    auditLogInsert(
      db,
      {
        actorId: input.actorId,
        action: "channel.archive",
        targetType: "channel",
        targetId: input.roomId,
        result: "success",
        traceId: input.traceId,
        // 理由の文は入れない（自由な文を監査に残さない）
        detail: { hasReason: input.reason !== null },
      },
      { onlyWhen: condition },
    ),
    archiveNotificationInsert(db, input, "channel.archived", condition),
    db.insert(channelArchiveEvents).select(sql`
      SELECT ${input.eventId}, ${input.roomId}, ${input.actorId}, ${input.now}, ${input.reason}, NULL, NULL
      WHERE ${condition}`),
    // 書き込み中の行は消さずに終了にする（C-239「アーカイブ時に解消」。番号を残し、復元の後に遅れて届いた保存した番号以下の報告を断る。ADR-0052）
    db
      .update(channelComposers)
      .set({ state: "ended" })
      .where(
        and(
          eq(channelComposers.channelId, input.roomId),
          eq(channelComposers.state, "composing"),
          condition,
        ),
      ),
    // その部屋の未停止行すべて（期限切れを含む）を消さずに停止にし、期限の列に確定の時刻を入れる（C-239。停止と同じく確定から10分残し、復元の後に遅れて届いた同じ回の延長を断る。ADR-0054）。
    // input.now は確定の時刻の ISO の文字列で、ミリ秒に直すだけ（時計は読まない）。停止済みの行は元の停止の時刻のまま。停止の監査は channel.archive に含める
    db
      .update(channelCloseCalls)
      .set({ stopped: 1, expiresAtMs: Date.parse(input.now) })
      .where(
        and(
          eq(channelCloseCalls.channelId, input.roomId),
          eq(channelCloseCalls.stopped, 0),
          condition,
        ),
      ),
    db
      .update(channels)
      .set({
        deletedAt: input.now,
        deletedBy: input.actorId,
        version: sql`${channels.version} + 1`,
        updatedAt: input.now,
      })
      .where(and(eq(channels.roomId, input.roomId), condition))
      .returning({ id: channels.roomId, version: channels.version }),
  ] as const;
}

/** 復元：前提の確認 → 監査 → 通知 → 記録を閉じる → UPDATE（変えた行を返す） */
export function channelRestoreStatements(
  db: Database,
  input: ChannelRestoreInput & { now: string },
) {
  const state = sql`c.deleted_at IS NOT NULL AND c.purpose = 'normal' AND NOT ${channelPurgingSql(sql`c.room_id`)}`;
  const condition = channelMatches(input, state);
  const eventOpen = sql`EXISTS (SELECT 1 FROM channel_archive_events e
    WHERE e.id = ${input.eventId} AND e.channel_id = ${input.roomId} AND e.restored_at IS NULL)`;
  const prerequisite = sql`${condition} AND ${eventOpen} AND ${recipientsUnchanged(input.roomId, input.actorId, input.recipientIds)}`;
  return [
    assertStatement(db, input.roomId, prerequisite),
    auditLogInsert(
      db,
      {
        actorId: input.actorId,
        action: "channel.restore",
        targetType: "channel",
        targetId: input.roomId,
        result: "success",
        traceId: input.traceId,
      },
      { onlyWhen: sql`${condition} AND ${eventOpen}` },
    ),
    archiveNotificationInsert(
      db,
      input,
      "channel.restored",
      sql`${condition} AND ${eventOpen}`,
    ),
    // 記録は消さずに閉じる（その回の理由を、古い通知のために残す）。UPDATE より前に置く（後ろだと状態の条件が偽になる）
    db
      .update(channelArchiveEvents)
      .set({ restoredBy: input.actorId, restoredAt: input.now })
      .where(
        and(
          eq(channelArchiveEvents.id, input.eventId),
          eq(channelArchiveEvents.channelId, input.roomId),
          isNull(channelArchiveEvents.restoredAt),
          condition,
        ),
      ),
    db
      .update(channels)
      .set({
        deletedAt: null,
        deletedBy: null,
        version: sql`${channels.version} + 1`,
        updatedAt: input.now,
      })
      .where(and(eq(channels.roomId, input.roomId), condition))
      .returning({ id: channels.roomId, version: channels.version }),
  ] as const;
}
