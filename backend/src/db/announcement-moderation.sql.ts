import { sql, type SQL } from "drizzle-orm";
import { ROLE_IDS } from "../lib/permissions";

/** 会社の範囲で有効な全体管理者にだけ、直接削除の権限がある。 */
export function globalAdminSql(userId: string): SQL {
  return sql`EXISTS (
    SELECT 1 FROM user_role_assignments a JOIN users u ON u.id = a.user_id
    WHERE a.user_id = ${userId} AND a.role_id = ${ROLE_IDS.globalAdmin}
      AND a.scope_type = 'company' AND u.is_active = 1
  )`;
}

export function departmentOwnerSql(userId: string, departmentId: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM user_role_assignments a JOIN users u ON u.id = a.user_id
    WHERE a.user_id = ${userId} AND a.role_id = ${ROLE_IDS.owner}
      AND a.scope_type = 'department' AND a.department_id = ${departmentId} AND u.is_active = 1
  )`;
}

export function announcementDeletionAllowed(input: {
  messageId: string;
  roomId: string;
  userId: string;
}): SQL {
  return sql`EXISTS (
    SELECT 1 FROM messages m
    JOIN channels c ON c.room_id = m.room_id
    JOIN departments d ON d.id = c.department_id
    WHERE m.id = ${input.messageId} AND m.room_id = ${input.roomId}
      AND m.deleted_at IS NULL AND m.sender_id <> ${input.userId}
      AND c.purpose = 'announcement' AND c.deleted_at IS NULL AND d.is_active = 1
      AND ${globalAdminSql(input.userId)}
  )`;
}
