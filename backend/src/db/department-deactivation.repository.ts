import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { departments } from "../../db/schema";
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
  bumpVersion,
  constraintOf,
  DepartmentConflictError,
  translateError,
} from "./department.repository";
import {
  pendingDepartmentEmergencyDeletionCount,
  voidPendingEmergencyRequestsOfDepartment,
} from "./emergency-deletion.sql";
import {
  createRoleAssignmentRepository,
  type RoleAssignmentRepository,
} from "./role-assignment.repository";

const flag = z.literal([0, 1]).transform((value) => value === 1);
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

export function createDepartmentDeactivationRepository(db: Database) {
  async function status(id: string, actorId: string): Promise<StatusResult> {
    const row = await db.get(deactivationStatusSql(id, actorId));
    const outcome = z
      .object({ allowed: flag, id: z.string().nullable() })
      .parse(row);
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
