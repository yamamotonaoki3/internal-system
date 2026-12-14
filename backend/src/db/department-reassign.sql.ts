import { sql, type SQL } from "drizzle-orm";
import {
  caseCreationRequestDepartments,
  caseCreationRequests,
  cases,
} from "../../db/schema";
import type { NotificationKind } from "../../../shared/notification-kinds";
import { afterCursor, type CursorPayload } from "../lib/cursor";
import { ROLE_IDS } from "../lib/permissions";
import { globalAdminSql } from "./announcement-moderation.sql";

export const reassignmentKinds = ["case", "case_request"] as const;
export type ReassignmentKind = (typeof reassignmentKinds)[number];
export type ReassignmentOverride = {
  kind: ReassignmentKind;
  id: string;
  toDepartmentId: string;
};
export type ReassignmentTargets = {
  id: string;
  toDepartmentId: string;
  overrides: ReassignmentOverride[];
};
export const reassignmentNotifications = [
  "case_request.reviewer_changed",
  "case_request.review_assigned",
] as const satisfies readonly NotificationKind[];
type ReassignmentNotification = (typeof reassignmentNotifications)[number];

// D1 は 1 値（文字列）が 2,000,000 バイトまで。いちばん大きい通知の行は 1 行約 121 バイトで、申請 1 件に最大 2 行になる。
// 4000 件で約 97 万バイトと、上限の半分未満に収まる件数にする（大きな部署への対応は #535）。
export const REASSIGNMENT_TARGET_LIMIT = 4000;

function caseIds(source: SQL) {
  return sql`SELECT cd.case_id AS id FROM case_departments cd WHERE cd.department_id = ${source}`;
}

function requestIds(source: SQL) {
  return sql`SELECT rd.request_id AS id FROM case_creation_request_departments rd
    WHERE rd.department_id = ${source} AND EXISTS (
      SELECT 1 FROM case_creation_requests r WHERE r.id = rd.request_id AND r.status = 'pending'
    )`;
}

function targets(source: SQL) {
  return sql`SELECT 'case' AS kind, c.id FROM (${caseIds(source)}) c
    UNION ALL SELECT 'case_request' AS kind, r.id FROM (${requestIds(source)}) r`;
}

const targetSet = sql`(SELECT json_group_array(json_array(kind, id) ORDER BY kind, id) FROM targets)`;

/** 対象が上限を超えるときは、大きな値を作らずに NULL を返す（呼び出し側が理由の分かるエラーにする） */
function withinLimit(value: SQL, limit: number) {
  return sql`CASE WHEN (SELECT count(*) FROM targets) > ${limit} THEN NULL ELSE ${value} END`;
}

export function reassignmentPageSql(
  id: string,
  actorId: string,
  { cursor, limit }: { cursor?: CursorPayload; limit: number },
  targetLimit = REASSIGNMENT_TARGET_LIMIT,
) {
  const caseAfter =
    cursor?.v === "case"
      ? afterCursor(
          { sort: cases.id, id: cases.id },
          { v: cursor.id, id: cursor.id },
          "asc",
        )
      : sql`${cursor === undefined}`;
  const requestAfter =
    cursor?.v === "case_request"
      ? afterCursor(
          { sort: caseCreationRequests.id, id: caseCreationRequests.id },
          { v: cursor.id, id: cursor.id },
          "asc",
        )
      : sql`1`;
  // 上限を超えるときは、ページと担当部署の行を読まない
  const inLimit = sql`(SELECT count(*) FROM targets) <= ${targetLimit}`;
  // 全件を1つの値にまとめると D1 の上限を超えうるため、担当部署は1件1行で返す。資格の確かめと取得は同じ文のまま
  return sql`
    WITH permission AS (SELECT ${globalAdminSql(actorId)} AS allowed),
    source AS (SELECT d.id FROM departments d, permission WHERE permission.allowed = 1 AND d.id = ${id}),
    targets AS MATERIALIZED (${targets(sql`(SELECT id FROM source)`)}),
    page AS MATERIALIZED (
      SELECT t.kind AS kind, t.id AS id, cases.title, cases.case_number, cases.status
      FROM targets t JOIN cases ON cases.id = t.id WHERE t.kind = 'case' AND ${caseAfter} AND ${inLimit}
      UNION ALL
      SELECT t.kind, t.id, case_creation_requests.title, NULL, case_creation_requests.status
      FROM targets t JOIN case_creation_requests ON case_creation_requests.id = t.id
      WHERE t.kind = 'case_request' AND ${requestAfter} AND ${inLimit}
      ORDER BY kind, id LIMIT ${limit + 1}
    ),
    links AS (
      SELECT p.kind, p.id, cd.department_id FROM page p
      JOIN case_departments cd ON p.kind = 'case' AND cd.case_id = p.id
      UNION ALL
      SELECT p.kind, p.id, rd.department_id FROM page p
      JOIN case_creation_request_departments rd ON p.kind = 'case_request' AND rd.request_id = p.id
    )
    SELECT 0 AS isItem, permission.allowed AS allowed, (SELECT id FROM source) AS id,
      ${withinLimit(targetSet, targetLimit)} AS targetSet, NULL AS kind, NULL AS itemId,
      NULL AS title, NULL AS caseNumber, NULL AS status,
      NULL AS departmentId, NULL AS departmentName, NULL AS departmentIsActive
    FROM permission
    UNION ALL
    SELECT 1, NULL, NULL, NULL, p.kind, p.id, p.title, p.case_number, p.status, d.id, d.name, d.is_active
    FROM page p JOIN links l ON l.kind = p.kind AND l.id = p.id JOIN departments d ON d.id = l.department_id
    ORDER BY isItem, kind, itemId, departmentName, departmentId`;
}

function overrideRows(input: ReassignmentTargets) {
  return sql`SELECT json_extract(value, '$.kind') AS kind, json_extract(value, '$.id') AS id,
    json_extract(value, '$.toDepartmentId') AS department_id FROM json_each(${JSON.stringify(input.overrides)})`;
}

function destination(scope: SQL, input: ReassignmentTargets) {
  return sql`coalesce((SELECT o.department_id FROM (${overrideRows(input)}) o
    WHERE o.kind = ${scope}.kind AND o.id = ${scope}.id), ${input.toDepartmentId})`;
}

function destinations(input: ReassignmentTargets) {
  return sql`SELECT ${input.toDepartmentId} AS id
    UNION SELECT o.department_id FROM (${overrideRows(input)}) o`;
}

function unmappedOverrides(input: ReassignmentTargets) {
  return sql`SELECT o.id FROM (${overrideRows(input)}) o
    WHERE NOT EXISTS (SELECT 1 FROM targets t WHERE t.kind = o.kind AND t.id = o.id)`;
}

function eligibleOwner(alias: SQL) {
  return sql`${alias}.role_id = ${ROLE_IDS.owner} AND ${alias}.scope_type = 'department'
    AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${alias}.user_id AND u.is_active = 1)`;
}

function reviewOwner(alias: SQL) {
  return sql`${eligibleOwner(alias)} AND ${alias}.user_id <> r.requested_by
    AND NOT EXISTS (SELECT 1 FROM user_role_assignments a WHERE a.user_id = ${alias}.user_id
      AND a.role_id = ${ROLE_IDS.globalAdmin} AND a.scope_type = 'company')`;
}

function recipients(input: ReassignmentTargets & { actorId: string }) {
  const [reviewerChanged, reviewAssigned] = reassignmentNotifications;
  return sql`
    requests AS MATERIALIZED (
      SELECT t.id, r.requested_by, ${destination(sql`t`, input)} AS department_id
      FROM targets t JOIN case_creation_requests r ON r.id = t.id WHERE t.kind = 'case_request'
    ),
    new_reviewers AS MATERIALIZED (
      SELECT DISTINCT r.id, o.user_id FROM requests r
      JOIN user_role_assignments o ON o.department_id = r.department_id
      WHERE ${reviewOwner(sql`o`)}
        AND NOT EXISTS (
          SELECT 1 FROM user_role_assignments old_owner
          JOIN case_creation_request_departments rd ON rd.department_id = old_owner.department_id
          WHERE rd.request_id = r.id AND old_owner.user_id = o.user_id AND ${eligibleOwner(sql`old_owner`)}
        )
    ),
    recipients AS (
      SELECT ${reviewAssigned} AS kind, n.id AS request_id, n.user_id FROM new_reviewers n
      WHERE n.user_id <> ${input.actorId}
      UNION ALL
      SELECT ${reviewerChanged}, r.id, r.requested_by FROM requests r
      JOIN users u ON u.id = r.requested_by AND u.is_active = 1
      WHERE r.requested_by <> ${input.actorId} AND (
        EXISTS (SELECT 1 FROM new_reviewers n WHERE n.id = r.id)
        OR EXISTS (SELECT 1 FROM user_role_assignments old_owner
          WHERE old_owner.department_id = ${input.id} AND ${reviewOwner(sql`old_owner`)})
      )
    )`;
}

const recipientSet = sql`(SELECT json_group_array(json_array(kind, request_id, user_id)
  ORDER BY kind, request_id, user_id) FROM recipients)`;

export function reassignmentFactsSql(
  input: ReassignmentTargets & { actorId: string },
  targetLimit = REASSIGNMENT_TARGET_LIMIT,
) {
  return sql`WITH permission AS (SELECT ${globalAdminSql(input.actorId)} AS allowed),
    source AS (SELECT ${input.id} AS id FROM permission WHERE allowed = 1),
    targets AS MATERIALIZED (${targets(sql`(SELECT id FROM source)`)}),
    destinations AS (${destinations(input)}), ${recipients(input)}
    SELECT permission.allowed, ${withinLimit(targetSet, targetLimit)} AS targetSet,
      ${withinLimit(recipientSet, targetLimit)} AS recipientSet,
      EXISTS (SELECT 1 FROM destinations dest LEFT JOIN departments d ON d.id = dest.id
        WHERE d.id IS NULL AND dest.id = ${input.toDepartmentId}) AS missingDefault,
      EXISTS (SELECT 1 FROM destinations dest LEFT JOIN departments d ON d.id = dest.id
        WHERE d.id IS NULL AND dest.id <> ${input.toDepartmentId}) AS missingOverride,
      EXISTS (SELECT 1 FROM destinations dest JOIN departments d ON d.id = dest.id WHERE d.is_active = 0) AS inactiveDestination,
      EXISTS (${unmappedOverrides(input)}) AS unmappedOverride
    FROM permission`;
}

export function reassignmentUnchanged(
  input: ReassignmentTargets & { actorId: string },
  snapshot: { targetSet: string; recipientSet: string },
) {
  return sql`(WITH targets AS MATERIALIZED (${targets(sql`${input.id}`)}),
    destinations AS (${destinations(input)}), ${recipients(input)}
    SELECT ${targetSet} = ${snapshot.targetSet} AND ${recipientSet} = ${snapshot.recipientSet}
      AND NOT EXISTS (
        SELECT 1 FROM destinations dest LEFT JOIN departments d ON d.id = dest.id AND d.is_active = 1
        WHERE d.id IS NULL OR d.id = ${input.id}
      ))`;
}

export function caseJoinRows(input: ReassignmentTargets) {
  return sql`SELECT DISTINCT c.channel_id, o.user_id FROM cases c
    JOIN (SELECT 'case' AS kind, id FROM (${caseIds(sql`${input.id}`)})) t ON t.id = c.id
    JOIN user_role_assignments o ON o.department_id = ${destination(sql`t`, input)}
    WHERE ${eligibleOwner(sql`o`)} AND NOT EXISTS (
      SELECT 1 FROM channel_members m WHERE m.channel_id = c.channel_id AND m.user_id = o.user_id
    )`;
}

export function reassignmentNoticeRows(
  kind: ReassignmentNotification,
  rows: string,
  now: string,
) {
  return sql`SELECT json_extract(n.value, '$[3]'), json_extract(n.value, '$[2]'), ${kind},
      NULL, NULL, json_extract(n.value, '$[1]'), ${now}, NULL FROM json_each(${rows}) n
    WHERE json_extract(n.value, '$[0]') = ${kind}`;
}

export function reassignedCaseRows(input: ReassignmentTargets) {
  return sql`SELECT t.id, ${destination(sql`t`, input)}
    FROM (SELECT 'case' AS kind, id FROM (${caseIds(sql`${input.id}`)})) t
    WHERE 1`;
}

export function reassignedRequestRows(input: ReassignmentTargets) {
  return sql`SELECT t.id, ${destination(sql`t`, input)}
    FROM (SELECT 'case_request' AS kind, id FROM (${requestIds(sql`${input.id}`)})) t
    WHERE 1`;
}

export function previousPendingRequestDepartment(id: string) {
  return sql`${caseCreationRequestDepartments.departmentId} = ${id}
    AND ${caseCreationRequestDepartments.requestId} IN (${requestIds(sql`${id}`)})`;
}

export function reassignmentComplete(id: string, originalTargets: string) {
  return sql`NOT EXISTS (${caseIds(sql`${id}`)})
    AND NOT EXISTS (${requestIds(sql`${id}`)})
    AND NOT EXISTS (SELECT 1 FROM json_each(${originalTargets}) t
      WHERE json_extract(t.value, '$[0]') = 'case' AND NOT EXISTS (
        SELECT 1 FROM case_departments cd WHERE cd.case_id = json_extract(t.value, '$[1]')
      ))`;
}
