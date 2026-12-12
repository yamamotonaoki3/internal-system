// 「この部屋を、この閲覧者が、いま見てよいか」の SQL の部品（#147 C-182(10)）。中身を読む SQL そのものの条件に入れ、
// 資格の確認と中身の取得の間に無効化が確定しても、非公開の中身を返さないようにする。
// roomViewableBy は書き込み・一覧・未読や通知向け（使用中だけ）、roomReadableBy は本文・付随情報と検索向け（#499）。
// どちらも有効な社員のうち、公開チャンネルの閲覧者、非公開チャンネルの参加者、DM の当事者に絞る。
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { channelPurgingSql } from "./channel-purge.sql";

function activeViewerSql(viewerId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM users vu WHERE vu.id = ${viewerId} AND vu.is_active = 1)`;
}

function channelAudienceSql(viewerId: string): SQL {
  return sql`(vc.visibility = 'public' OR EXISTS (
    SELECT 1 FROM channel_members vm WHERE vm.channel_id = vc.room_id AND vm.user_id = ${viewerId}))`;
}

function directMemberSql(roomId: SQLWrapper, viewerId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM conversation_members vv
    WHERE vv.conversation_id = ${roomId} AND vv.user_id = ${viewerId})`;
}

function roomAudience(roomId: SQLWrapper, viewerId: string, state: SQL): SQL {
  return sql`(${activeViewerSql(viewerId)} AND (EXISTS (
    SELECT 1 FROM channels vc WHERE vc.room_id = ${roomId} AND ${state}
      AND ${channelAudienceSql(viewerId)}) OR ${directMemberSql(roomId, viewerId)}))`;
}

export function roomViewableBy(roomId: SQLWrapper, viewerId: string): SQL {
  return roomAudience(roomId, viewerId, sql`vc.deleted_at IS NULL`);
}

export function roomReadableBy(roomId: SQLWrapper, viewerId: string): SQL {
  return roomAudience(
    roomId,
    viewerId,
    sql`(vc.deleted_at IS NULL OR (vc.purpose <> 'case' AND NOT ${channelPurgingSql(sql`vc.room_id`)}))`,
  );
}

/** 状態を表示できる相手だけにアーカイブを知らせる。 */
export function roomArchivedForViewer(
  roomId: SQLWrapper,
  viewerId: string,
): SQL {
  return sql`(${activeViewerSql(viewerId)} AND EXISTS (
    SELECT 1 FROM channels vc WHERE vc.room_id = ${roomId} AND vc.deleted_at IS NOT NULL
      AND ${channelAudienceSql(viewerId)}))`;
}

/** このメッセージの部屋を、この閲覧者がいま見てよいか。messageId は値か、外側の列を入れ子の SQL（sql`${表.列}`）で渡す */
export function messageViewableBy(
  messageId: SQLWrapper,
  viewerId: string,
): SQL {
  return sql`EXISTS (SELECT 1 FROM messages vmsg
    WHERE vmsg.id = ${messageId} AND ${roomViewableBy(sql`vmsg.room_id`, viewerId)})`;
}

/** 本文と付随情報を、その時点で部屋を読める相手だけに返す。 */
export function messageReadableBy(
  messageId: SQLWrapper,
  viewerId: string,
): SQL {
  return sql`EXISTS (SELECT 1 FROM messages vmsg
    WHERE vmsg.id = ${messageId} AND ${roomReadableBy(sql`vmsg.room_id`, viewerId)})`;
}

/**
 * 一覧・検索に DM の部屋を含めてよいか。includeDirect が偽（perm.dm.message.view がない）なら、DM でない部屋だけが真。
 * 取得の後に除くとページの件数とカーソルがずれるため、SQL の条件で除く（案件の部屋の caseRoomListable と同じ作り）
 */
export function directRoomListable(
  roomId: SQLWrapper,
  includeDirect: boolean,
): SQL {
  if (includeDirect) return sql`1 = 1`;
  return sql`NOT EXISTS (SELECT 1 FROM conversation_members dv WHERE dv.conversation_id = ${roomId})`;
}
