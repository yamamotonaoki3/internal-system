// 「この部屋が案件専用チャンネルなら、案件が進行中か」の SQL の部品（#148。5-1 AC-11）。案件でない部屋は真。
// 書き込みの SQL の条件に入れ、Service の確認の後に案件が終了しても、終了した案件の部屋に行を書かないようにする。
// 外側の列は、表の名前つき・別名つきの SQL の式（sql`c.room_id` 等）で渡す。列オブジェクトを渡すと、表の名前なしで書き出され、
// 内側の cases の同じ名前の列として解釈されうる（#294）。内側の表には別名 k を付ける。
import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { channelPurgingSql } from "./channel-purge.sql";

export function caseRoomOpen(roomId: SQLWrapper): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM cases k WHERE k.channel_id = ${roomId} AND k.status <> 'active')`;
}

/**
 * 案件専用チャンネルが、アーカイブされておらず、物理削除の最中でもないこと（#151。C-245）。案件の部屋に対してだけ使う（案件の行を持つ条件の中で）。
 * アーカイブ・物理削除の状態は部屋（channels）の列と物理削除の記録で持つため、案件の読み書きの SQL はこの条件を加えて、中身を閉じる。
 * 外側の列の渡し方は caseRoomOpen と同じ（表の名前つきの式）。内側の表には別名 ac を付ける。
 */
export function caseRoomNotArchived(roomId: SQLWrapper): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM channels ac WHERE ac.room_id = ${roomId}
    AND (ac.deleted_at IS NOT NULL OR ${channelPurgingSql(sql`ac.room_id`)}))`;
}

/**
 * 案件の中身（概要・詳細・TODO・添付の一覧など、読み取り）を、この閲覧者に見せてよい部屋か（#151。C-245）。
 * 一覧・検索・類似件名は、アーカイブ中は誰にも出さない（全体管理者にも。C-245(4)）ので、ここではなく caseRoomNotArchived を直接使う。
 * いまは「アーカイブ中・物理削除の最中でないこと」だけ。アーカイブ中の閲覧の許可（151-d）を持つ人を足すのは、ここだけにする（そのとき、閲覧者の ID を引数に足す）
 * （書き込みは許可があっても閉じたままなので、書き込みの条件は caseRoomNotArchived をそのまま使う）。
 */
export function caseContentReadableBy(roomId: SQLWrapper): SQL {
  return caseRoomNotArchived(roomId);
}

/**
 * 一覧（スレッドの一覧・未読の対象）に案件専用チャンネルを含めてよいか。includeCase が偽（perm.case.view がない）なら、案件でない部屋だけが真。
 * 取得の後に除くとページの件数とカーソルがずれるため、SQL の条件で除く（DM の includeDirect と同じ作り）。
 */
export function caseRoomListable(
  roomId: SQLWrapper,
  includeCase: boolean,
): SQL {
  if (includeCase) return sql`1 = 1`;
  return sql`NOT EXISTS (SELECT 1 FROM cases k WHERE k.channel_id = ${roomId})`;
}
