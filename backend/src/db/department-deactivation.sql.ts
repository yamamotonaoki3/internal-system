import { sql } from "drizzle-orm";
import { ROLE_IDS } from "../lib/permissions";
import { globalAdminSql } from "./announcement-moderation.sql";

export function deactivationConditions(id: string) {
  return {
    memberCount: sql`(SELECT count(*) FROM users u WHERE u.department_id = ${id})`,
    ownerHandedOver: sql`NOT EXISTS (
      SELECT 1 FROM user_role_assignments owner
      WHERE owner.department_id = ${id} AND owner.role_id = ${ROLE_IDS.owner}
        AND owner.scope_type = 'department'
        AND NOT EXISTS (
          SELECT 1 FROM user_role_assignments admin
          JOIN users u ON u.id = admin.user_id
          WHERE admin.user_id = owner.user_id AND admin.role_id = ${ROLE_IDS.globalAdmin}
            AND admin.scope_type = 'company' AND u.is_active = 1
        )
    )`,
    caseCount: sql`(SELECT count(*) FROM case_departments cd WHERE cd.department_id = ${id})`,
    requestCount: sql`(
      SELECT count(*) FROM case_creation_request_departments rd
      WHERE rd.department_id = ${id} AND EXISTS (
        SELECT 1 FROM case_creation_requests r WHERE r.id = rd.request_id AND r.status = 'pending'
      )
    )`,
  };
}

export function deactivationStatusSql(id: string, actorId: string) {
  const { memberCount, ownerHandedOver, caseCount, requestCount } =
    deactivationConditions(id);
  // 権限と条件を同じ読み取りで確定させる。左結合のため、拒否と部署なしを区別できる。
  return sql`
    WITH permission AS (SELECT ${globalAdminSql(actorId)} AS allowed)
    SELECT permission.allowed, d.id, d.name, d.is_active AS isActive, d.version,
      CASE WHEN d.id IS NOT NULL THEN ${memberCount} END AS memberCount,
      CASE WHEN d.id IS NOT NULL THEN ${ownerHandedOver} END AS ownerHandedOver,
      CASE WHEN d.id IS NOT NULL THEN ${caseCount} END AS caseCount,
      CASE WHEN d.id IS NOT NULL THEN ${requestCount} END AS requestCount
    FROM permission
    LEFT JOIN departments d ON permission.allowed = 1 AND d.id = ${id}`;
}

/** 親投稿・返信は、いずれもお知らせ専用チャンネルの部屋の ID で絞る。 */
export function announcementDepartmentMessages(id: string) {
  return sql`SELECT m.id FROM channels c
    JOIN messages m ON m.room_id = c.room_id
    WHERE c.department_id = ${id} AND c.purpose = 'announcement'`;
}
