import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  caseCreationRequestDepartments,
  caseDepartments,
  channelMembers,
  departments,
  notifications,
} from "../../db/schema";
import { toPage, type CursorPayload } from "../lib/cursor";
import { isUlid, newUlid } from "../lib/ulid";
import { globalAdminSql } from "./announcement-moderation.sql";
import { auditLogInsert } from "./audit-log.repository";
import {
  pendingDepartmentChangeRequestCount,
  voidPendingChangeRequestsOfDepartment,
} from "./change-request.sql";
import { withDatabase, type Database } from "./database";
import {
  deactivationConditions,
  deactivationStatusSql,
} from "./department-deactivation.sql";
import {
  assertStatement,
  bumpVersion,
  constraintOf,
  DepartmentConflictError,
  translateError,
} from "./department.repository";
import {
  caseJoinRows,
  previousPendingRequestDepartment,
  REASSIGNMENT_TARGET_LIMIT,
  reassignedCaseRows,
  reassignedRequestRows,
  reassignmentComplete,
  reassignmentFactsSql,
  reassignmentKinds,
  reassignmentNoticeRows,
  reassignmentNotifications,
  reassignmentPageSql,
  reassignmentUnchanged,
  type ReassignmentOverride,
} from "./department-reassign.sql";
import {
  pendingDepartmentEmergencyDeletionCount,
  voidPendingEmergencyRequestsOfDepartment,
} from "./emergency-deletion.sql";
import {
  createRoleAssignmentRepository,
  type RoleAssignmentRepository,
} from "./role-assignment.repository";

export {
  REASSIGNMENT_TARGET_LIMIT,
  reassignmentKinds,
} from "./department-reassign.sql";

const flag = z.literal([0, 1]).transform((value) => value === 1);
const scopedDepartment = z.object({ allowed: flag, id: z.string().nullable() });
const statusSchema = z.object({
  id: z.string(),
  name: z.string(),
  isActive: flag,
  version: z.number().int(),
  memberCount: z.number().int().nonnegative(),
  ownerHandedOver: flag,
  caseCount: z.number().int().nonnegative(),
  requestCount: z.number().int().nonnegative(),
});

export type DepartmentDeactivationStatus = z.infer<typeof statusSchema> & {
  canDeactivate: boolean;
};
export type DeactivatedDepartment = {
  id: string;
  isActive: false;
  version: number;
  updatedAt: string;
};

type StatusResult =
  | { kind: "forbidden" | "not_found" }
  | { kind: "found"; status: DepartmentDeactivationStatus };
type DeactivateInput = {
  id: string;
  actorId: string;
  version: number;
  traceId: string;
  now: string;
};

export type DepartmentReassignmentInput = {
  toDepartmentId: string;
  expectedCaseCount: number;
  expectedRequestCount: number;
  targetToken: string;
  overrides: ReassignmentOverride[];
};
type ReassignWrite = DeactivateInput & DepartmentReassignmentInput;
type ReassignmentItem = {
  kind: (typeof reassignmentKinds)[number];
  id: string;
  title: string;
  caseNumber: string | null;
  status: "active" | "closed" | "pending";
  departments: { id: string; name: string; isActive: boolean }[];
};

const reassignmentPageSummary = scopedDepartment.extend({
  targetSet: z.string().nullable(),
});
const reassignmentDepartmentRow = z.object({
  kind: z.enum(reassignmentKinds),
  itemId: z.string().refine(isUlid),
  title: z.string(),
  caseNumber: z.string().nullable(),
  status: z.enum(["active", "closed", "pending"]),
  departmentId: z.string().refine(isUlid),
  departmentName: z.string(),
  departmentIsActive: flag,
});

/** 担当部署1件ごとの行を、対象ごとにまとめる（行は対象の順、その中は部署名の順） */
function groupReassignmentItems(rows: unknown[]) {
  const items = new Map<string, ReassignmentItem>();
  for (const row of z.array(reassignmentDepartmentRow).parse(rows)) {
    const key = `${row.kind}:${row.itemId}`;
    const item = items.get(key) ?? {
      kind: row.kind,
      id: row.itemId,
      title: row.title,
      caseNumber: row.caseNumber,
      status: row.status,
      departments: [],
    };
    item.departments.push({
      id: row.departmentId,
      name: row.departmentName,
      isActive: row.departmentIsActive,
    });
    items.set(key, item);
  }
  return [...items.values()];
}
const reassignmentFacts = z.object({
  allowed: flag,
  targetSet: z.string().nullable(),
  recipientSet: z.string().nullable(),
  missingDefault: flag,
  missingOverride: flag,
  inactiveDestination: flag,
  unmappedOverride: flag,
});

async function reassignmentToken(id: string, targetSet: string) {
  const data = new TextEncoder().encode(`${id}:${targetSet}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Buffer.from(digest).toString("hex");
}

export class ReassignmentDestinationMissing extends DepartmentConflictError {
  constructor(readonly field: "toDepartmentId" | "overrides") {
    super("target_not_found");
  }
}

export class DepartmentDeactivationAuthorityChanged extends DepartmentConflictError {
  constructor(cause: unknown) {
    super("state_changed", { cause });
  }
}

function blocker(status: z.infer<typeof statusSchema>, version: number) {
  if (!status.isActive) return "inactive_department";
  if (status.version !== version) return "version";
  if (status.memberCount !== 0) return "members_remain";
  if (!status.ownerHandedOver) return "owner_not_handed_over";
  if (status.caseCount !== 0 || status.requestCount !== 0)
    return "targets_remain";
  return null;
}

function requireWithinLimit(facts: z.infer<typeof reassignmentFacts>) {
  const { targetSet, recipientSet } = facts;
  if (targetSet === null || recipientSet === null)
    throw new DepartmentConflictError("too_many_targets");
  return { ...facts, targetSet, recipientSet };
}

/** 付け替えの batch が制約違反で取り消されたときの理由。想定しない失敗はそのまま返す */
function reassignmentFailure(error: unknown): unknown {
  const constraint = constraintOf(error);
  if (constraint?.kind !== "not_null") return error;
  if (constraint.target === "departments.is_active")
    return new DepartmentDeactivationAuthorityChanged(error);
  if (constraint.target === "departments.created_at")
    return new DepartmentConflictError("too_many_targets", { cause: error });
  if (constraint.target === "departments.version") return translateError(error);
  return error;
}

async function assertReassignmentFacts(
  input: ReassignWrite,
  status: DepartmentDeactivationStatus,
  facts: ReturnType<typeof requireWithinLimit>,
) {
  if (facts.missingDefault)
    throw new ReassignmentDestinationMissing("toDepartmentId");
  if (facts.missingOverride)
    throw new ReassignmentDestinationMissing("overrides");
  if (facts.inactiveDestination)
    throw new DepartmentConflictError("target_inactive");
  const { id, expectedCaseCount, expectedRequestCount, targetToken } = input;
  if (
    status.caseCount !== expectedCaseCount ||
    status.requestCount !== expectedRequestCount ||
    facts.unmappedOverride ||
    (await reassignmentToken(id, facts.targetSet)) !== targetToken
  )
    throw new DepartmentConflictError("targets_changed");
  if (expectedCaseCount + expectedRequestCount === 0)
    throw new DepartmentConflictError("no_targets");
}

export function createDepartmentDeactivationRepository(
  db: Database,
  { targetLimit = REASSIGNMENT_TARGET_LIMIT } = {},
) {
  async function status(id: string, actorId: string): Promise<StatusResult> {
    const row = await db.get(deactivationStatusSql(id, actorId));
    const outcome = scopedDepartment.parse(row);
    if (!outcome.allowed) return { kind: "forbidden" };
    if (outcome.id === null) return { kind: "not_found" };
    const facts = statusSchema.parse(row);
    return {
      kind: "found",
      status: {
        ...facts,
        canDeactivate: blocker(facts, facts.version) === null,
      },
    };
  }

  return {
    status,
    async reassignmentTargets(
      id: string,
      actorId: string,
      input: { limit: number; cursor?: CursorPayload },
    ) {
      const [summary, ...rows] = await db.all(
        reassignmentPageSql(id, actorId, input, targetLimit),
      );
      const outcome = reassignmentPageSummary.parse(summary);
      if (!outcome.allowed) return { kind: "forbidden" } as const;
      if (outcome.id === null) return { kind: "not_found" } as const;
      if (outcome.targetSet === null)
        throw new DepartmentConflictError("too_many_targets");
      const items = groupReassignmentItems(rows);
      return {
        kind: "found",
        page: {
          ...toPage(items, input.limit, (item) => ({
            v: item.kind,
            id: item.id,
          })),
          targetToken: await reassignmentToken(id, outcome.targetSet),
        },
      } as const;
    },
    async reassign(input: ReassignWrite) {
      const {
        id,
        actorId,
        version,
        now,
        traceId,
        expectedCaseCount,
        expectedRequestCount,
      } = input;
      const current = await status(id, actorId);
      if (current.kind !== "found") return current.kind;
      if (!current.status.isActive)
        throw new DepartmentConflictError("inactive_department");
      if (current.status.version !== version)
        throw new DepartmentConflictError("version");
      const found = reassignmentFacts.parse(
        await db.get(reassignmentFactsSql(input, targetLimit)),
      );
      if (!found.allowed) return "forbidden";
      const facts = requireWithinLimit(found);
      await assertReassignmentFacts(input, current.status, facts);

      // 採番した行と最新の審査者・申請者の組が同じことを、書き込み前に batch の中で確かめる。
      const recipients = z
        .array(
          z.tuple([
            z.enum(reassignmentNotifications),
            z.string().refine(isUlid),
            z.string().refine(isUlid),
          ]),
        )
        .parse(JSON.parse(facts.recipientSet));
      const noticeRows = JSON.stringify(
        recipients.map((row) => [...row, newUlid()]),
      );
      const notifiedRequestCount = new Set(
        recipients.map(([, requestId]) => requestId),
      ).size;
      const authorized = globalAdminSql(actorId);
      const joins = caseJoinRows(input);
      const { caseCount, requestCount } = deactivationConditions(id);
      const overLimit = sql`${caseCount} + ${requestCount} > ${targetLimit}`;
      try {
        const [updated, , , , joined] = await db.batch([
          db
            .update(departments)
            .set({
              isActive: sql`CASE WHEN ${authorized} THEN ${departments.isActive} ELSE NULL END`,
              // 書き込みの直前に上限を超えたら、集合を作らずに created_at の NOT NULL 違反で全体を取り消す
              version: sql`CASE WHEN NOT (${authorized}) OR ${overLimit} THEN ${departments.version}
              WHEN ${caseCount} = ${expectedCaseCount} AND ${requestCount} = ${expectedRequestCount}
                AND ${reassignmentUnchanged(input, facts)} THEN ${bumpVersion(version)} ELSE NULL END`,
              createdAt: sql`CASE WHEN ${authorized} AND ${overLimit} THEN NULL ELSE ${departments.createdAt} END`,
              updatedAt: now,
            })
            .where(eq(departments.id, id))
            .returning({ version: departments.version }),
          auditLogInsert(
            db,
            {
              actorId,
              action: "department.reassign",
              targetType: "department",
              targetId: id,
              traceId,
              result: "success",
            },
            {
              onlyWhen: sql`changes() = 1`,
              detailSql: sql`json_object(
              'toDepartmentId', ${input.toDepartmentId}, 'overrideCount', ${input.overrides.length},
              'caseCount', ${caseCount}, 'requestCount', ${requestCount},
              'caseJoinCount', (SELECT count(*) FROM (${joins})), 'notifiedRequestCount', ${notifiedRequestCount},
              'previousVersion', ${version}, 'nextVersion', ${version + 1}
            )`,
            },
          ),
          db
            .insert(notifications)
            .select(
              reassignmentNoticeRows(
                reassignmentNotifications[0],
                noticeRows,
                now,
              ),
            ),
          db
            .insert(notifications)
            .select(
              reassignmentNoticeRows(
                reassignmentNotifications[1],
                noticeRows,
                now,
              ),
            ),
          db
            .insert(channelMembers)
            .select(
              sql`SELECT j.channel_id, j.user_id, ${now} FROM (${joins}) j`,
            ),
          db
            .insert(caseDepartments)
            .select(reassignedCaseRows(input))
            .onConflictDoNothing({
              target: [caseDepartments.caseId, caseDepartments.departmentId],
            }),
          db
            .delete(caseDepartments)
            .where(eq(caseDepartments.departmentId, id)),
          db
            .insert(caseCreationRequestDepartments)
            .select(reassignedRequestRows(input))
            .onConflictDoNothing({
              target: [
                caseCreationRequestDepartments.requestId,
                caseCreationRequestDepartments.departmentId,
              ],
            }),
          db
            .delete(caseCreationRequestDepartments)
            .where(previousPendingRequestDepartment(id)),
          assertStatement(db, id, [reassignmentComplete(id, facts.targetSet)]),
        ]);
        const row = updated[0];
        if (row === undefined)
          throw new DepartmentConflictError("state_changed");
        return {
          departmentId: id,
          version: row.version,
          updatedAt: now,
          caseCount: expectedCaseCount,
          requestCount: expectedRequestCount,
          caseJoinCount: joined.meta.changes,
          notifiedRequestCount,
        };
      } catch (error) {
        throw reassignmentFailure(error);
      }
    },
    async deactivate(
      input: DeactivateInput,
    ): Promise<DeactivatedDepartment | "forbidden" | "not_found"> {
      const { id, actorId, version, traceId, now } = input;
      const current = await status(id, actorId);
      if (current.kind !== "found") return current.kind;
      const reason = blocker(current.status, version);
      if (reason !== null) throw new DepartmentConflictError(reason);
      const { memberCount, ownerHandedOver, caseCount, requestCount } =
        deactivationConditions(id);
      const authorized = globalAdminSql(actorId);
      try {
        const [updated] = await db.batch([
          db
            .update(departments)
            .set({
              // 認可の失敗は専用の列で区別する。同時にほかの条件が崩れても拒否を監査できる。
              isActive: sql`CASE WHEN ${authorized} THEN 0 ELSE NULL END`,
              updatedAt: now,
              version: sql`CASE WHEN NOT (${authorized}) THEN ${departments.version}
                WHEN ${memberCount} = 0 AND ${ownerHandedOver}
                AND ${caseCount} = 0 AND ${requestCount} = 0
                THEN ${bumpVersion(version)} ELSE NULL END`,
            })
            .where(eq(departments.id, id))
            .returning({
              version: departments.version,
              updatedAt: departments.updatedAt,
            }),
          auditLogInsert(
            db,
            {
              actorId,
              action: "department.deactivate",
              targetType: "department",
              targetId: id,
              traceId,
              result: "success",
            },
            {
              onlyWhen: sql`changes() = 1`,
              detailSql: sql`json_object(
              'previousVersion', ${version}, 'nextVersion', ${version + 1},
              'voidedChangeRequestCount', ${pendingDepartmentChangeRequestCount(id)},
              'voidedEmergencyDeletionCount', ${pendingDepartmentEmergencyDeletionCount(id)}
            )`,
            },
          ),
          voidPendingChangeRequestsOfDepartment(db, id, now),
          voidPendingEmergencyRequestsOfDepartment(db, id, now),
        ]);
        const row = updated[0];
        if (row === undefined)
          throw new DepartmentConflictError("state_changed");
        return {
          id,
          isActive: false,
          version: row.version,
          updatedAt: row.updatedAt ?? now,
        };
      } catch (error) {
        const constraint = constraintOf(error);
        if (
          constraint?.kind === "not_null" &&
          constraint.target === "departments.is_active"
        )
          throw new DepartmentDeactivationAuthorityChanged(error);
        throw translateError(error);
      }
    },
  };
}

export type DepartmentDeactivationRepository = ReturnType<
  typeof createDepartmentDeactivationRepository
>;

export function withDepartmentDeactivation<T>(
  env: Env,
  run: (
    repository: DepartmentDeactivationRepository,
    roles: RoleAssignmentRepository,
  ) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) =>
    run(
      createDepartmentDeactivationRepository(db),
      createRoleAssignmentRepository(db),
    ),
  );
}
