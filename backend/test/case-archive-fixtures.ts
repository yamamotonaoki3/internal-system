// #151（151-b）のテストで使う、案件のアーカイブの準備・読み取り（識別子で消す後始末は cleanupCaseTestData に任せる）。
// 案件の世界は case-room-fixtures.ts（setupCaseRoomWorld）・case-request-fixtures.ts（setupCaseWorld）を使う。
// 直接作るのは「アーカイブの結果」だけ（deleted_at・deleted_by・版+1・開いている記録の行）。API を通した結果との一致は cases.archive.test.ts で確かめる。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { CASES_BASE } from "./case-fixtures";
import { testId } from "./role-fixtures";

/** EP-5-21 のパス */
export const archivePath = (caseId: string) => `${CASES_BASE}/${caseId}/delete`;

/** 直接作るアーカイブの時刻 */
export const CASE_ARCHIVED_AT = "2026-11-18T00:00:00.000Z";

/** 案件の部屋のアーカイブの結果を直接作り、開いている記録の ID を返す（API を通さない準備） */
export async function archiveCaseRoom(
  roomId: string,
  archivedBy: string,
  reason: string | null = null,
): Promise<string> {
  const eventId = testId("CARC");
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE channels SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE room_id = ?",
    ).bind(CASE_ARCHIVED_AT, archivedBy, roomId),
    env.DB.prepare(
      "INSERT INTO channel_archive_events (id, channel_id, archived_by, archived_at, reason, restored_by, restored_at) VALUES (?, ?, ?, ?, ?, NULL, NULL)",
    ).bind(eventId, roomId, archivedBy, CASE_ARCHIVED_AT, reason),
  ]);
  return eventId;
}

/** 復元の結果を直接作る（アーカイブ中でなくす） */
export async function restoreCaseRoom(roomId: string) {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE channels SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE room_id = ?",
    ).bind(roomId),
    env.DB.prepare(
      "UPDATE channel_archive_events SET restored_at = ? WHERE channel_id = ? AND restored_at IS NULL",
    ).bind(CASE_ARCHIVED_AT, roomId),
  ]);
}

export type ChannelStateRow = {
  deleted_at: string | null;
  deleted_by: string | null;
  version: number;
};

export async function channelState(roomId: string): Promise<ChannelStateRow> {
  const row = await env.DB.prepare(
    "SELECT deleted_at, deleted_by, version FROM channels WHERE room_id = ?",
  )
    .bind(roomId)
    .first<ChannelStateRow>();
  if (row === null) throw new Error(`部屋 ${roomId} がありません`);
  return row;
}

export type ArchiveEventRow = {
  id: string;
  channel_id: string;
  archived_by: string;
  archived_at: string;
  reason: string | null;
  restored_by: string | null;
  restored_at: string | null;
};

/** 部屋のアーカイブの記録（古い順） */
export async function archiveEventsOf(
  roomId: string,
): Promise<ArchiveEventRow[]> {
  return (
    await env.DB.prepare(
      "SELECT id, channel_id, archived_by, archived_at, reason, restored_by, restored_at FROM channel_archive_events WHERE channel_id = ? ORDER BY archived_at, id",
    )
      .bind(roomId)
      .all<ArchiveEventRow>()
  ).results;
}

export type CaseArchiveAuditRow = {
  actor_id: string;
  action: string;
  target_type: string;
  target_id: string | null;
  result: string;
  detail: string | null;
};

/** アーカイブの監査（書かれた順） */
export async function caseArchiveAudits(
  caseId?: string,
): Promise<CaseArchiveAuditRow[]> {
  const where = caseId === undefined ? "" : " AND target_id = ?";
  const statement = env.DB.prepare(
    `SELECT actor_id, action, target_type, target_id, result, detail FROM audit_logs
     WHERE action = 'case.archive'${where} ORDER BY occurred_at, id`,
  );
  return (
    await (
      caseId === undefined ? statement : statement.bind(caseId)
    ).all<CaseArchiveAuditRow>()
  ).results;
}

export type ArchiveNotificationRow = {
  user_id: string;
  kind: string;
  room_id: string | null;
  message_id: string | null;
  target_id: string | null;
};

/** アーカイブの通知（宛先の順） */
export async function caseArchiveNotifications(
  roomId?: string,
): Promise<ArchiveNotificationRow[]> {
  const where = roomId === undefined ? "" : " AND room_id = ?";
  const statement = env.DB.prepare(
    `SELECT user_id, kind, room_id, message_id, target_id FROM notifications
     WHERE kind = 'case.archived'${where} ORDER BY user_id, id`,
  );
  return (
    await (
      roomId === undefined ? statement : statement.bind(roomId)
    ).all<ArchiveNotificationRow>()
  ).results;
}

/**
 * 取り消し・拒否の確認用：案件・部屋・参加・アーカイブの記録・案件の監査・通知・TODO・メッセージの全体。
 * 失敗した操作の後で、前と完全に同じであることを確かめる（アーカイブ中の書き込みが DB を変えないことの確認にも使う）
 */
export async function archiveSnapshot() {
  const all = async (sql: string) =>
    (await env.DB.prepare(sql).all<Record<string, unknown>>()).results;
  return {
    cases: await all(
      "SELECT id, title, description, due_date, status, version, updated_at FROM cases ORDER BY id",
    ),
    channels: await all(
      "SELECT room_id, deleted_at, deleted_by, version FROM channels WHERE purpose = 'case' ORDER BY room_id",
    ),
    members: await all(
      "SELECT channel_id, user_id, joined_at FROM channel_members WHERE channel_id IN (SELECT channel_id FROM cases) ORDER BY channel_id, user_id",
    ),
    departments: await all(
      "SELECT case_id, department_id FROM case_departments ORDER BY case_id, department_id",
    ),
    events: await all(
      "SELECT id, channel_id, archived_by, archived_at, reason, restored_by, restored_at FROM channel_archive_events ORDER BY id",
    ),
    todos: await all(
      "SELECT id, case_id, title, is_done, version, deleted_at FROM case_todos ORDER BY id",
    ),
    todoEvents: await all(
      "SELECT id, todo_id, kind FROM case_todo_events ORDER BY id",
    ),
    messages: await all(
      "SELECT id, room_id, body, deleted_at, edited_at FROM messages WHERE room_id IN (SELECT channel_id FROM cases) ORDER BY id",
    ),
    attachments: await all("SELECT * FROM message_attachments ORDER BY id"),
    reactions: await all(
      "SELECT * FROM message_reactions ORDER BY message_id, user_id, kind, value",
    ),
    readPositions: await all(
      "SELECT * FROM read_positions ORDER BY user_id, room_id",
    ),
    threadReadPositions: await all(
      "SELECT * FROM thread_read_positions ORDER BY user_id, parent_message_id",
    ),
    notifications: await all(
      "SELECT id, user_id, kind, room_id, target_id FROM notifications ORDER BY id",
    ),
    audits: await all(
      "SELECT action, target_id, result FROM audit_logs WHERE action LIKE 'case.%' ORDER BY occurred_at, id",
    ),
  };
}
