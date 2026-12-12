import {
  DepartmentDeactivationAuthorityChanged,
  withDepartmentDeactivation,
  type DepartmentDeactivationRepository,
} from "../db/department-deactivation.repository";
import {
  DepartmentConflictError,
  type ConflictReason,
} from "../db/department.repository";
import type { RoleAssignmentRepository } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { createLogger } from "../lib/logger/logger";
import { createAppAuthorizer } from "./authorizer";
import { assertRecentReauth } from "./credentials.service";
import type { DepartmentActor } from "./department.service";

const staleMessage = "他の人が先に更新しました。読み込み直してください";
const messages: Partial<Record<ConflictReason, string>> = {
  inactive_department: "無効な部署は変更できません",
  members_remain:
    "所属している社員がいるため、無効にできません。先に全員を異動してください",
  owner_not_handed_over:
    "オーナーを引き継いでいないため、無効にできません。先にオーナーを交代してください",
  targets_remain:
    "担当部署の付け替えが済んでいない案件・申請があるため、無効にできません",
  version: staleMessage,
  state_changed: staleMessage,
};

export function createDepartmentDeactivationService(
  repository: DepartmentDeactivationRepository,
  roles: RoleAssignmentRepository,
) {
  function authorize(
    actor: DepartmentActor,
    assignments = roles,
  ): Promise<void> {
    return createAppAuthorizer(assignments, {
      logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
    }).authorize({ userId: actor.userId }, "perm.workspace.create", {
      type: "company",
    });
  }

  async function denyAccess(actor: DepartmentActor): Promise<never> {
    // 読み取りや書き込みの時点の判定を使う。役割が戻っても、この拒否は監査に残す。
    await authorize(actor, { findByUserId: async () => null });
    throw new Error("部署の閲覧拒否が認可に通りました");
  }

  function rejectStatus(
    actor: DepartmentActor,
    kind: "forbidden" | "not_found",
  ) {
    if (kind === "not_found")
      throw new AppError("NOT_FOUND", "部署が見つかりません");
    return denyAccess(actor);
  }

  return {
    async status(actor: DepartmentActor, id: string) {
      await authorize(actor);
      const result = await repository.status(id, actor.userId);
      if (result.kind === "found") return result.status;
      return rejectStatus(actor, result.kind);
    },
    async deactivate(actor: DepartmentActor, id: string, version: number) {
      await authorize(actor);
      const now = new Date();
      assertRecentReauth(actor.reauthenticatedAt, now);
      try {
        const result = await repository.deactivate({
          id,
          version,
          actorId: actor.userId,
          traceId: actor.traceId,
          now: now.toISOString(),
        });
        if (typeof result !== "string") return result;
        return rejectStatus(actor, result);
      } catch (error) {
        if (error instanceof DepartmentDeactivationAuthorityChanged)
          return denyAccess(actor);
        const message =
          error instanceof DepartmentConflictError
            ? messages[error.reason]
            : undefined;
        if (message !== undefined) {
          throw new AppError("CONFLICT", message, {}, { cause: error });
        }
        throw error;
      }
    },
  };
}

export function withDepartmentDeactivationService<T>(
  env: Env,
  run: (
    service: ReturnType<typeof createDepartmentDeactivationService>,
  ) => Promise<T>,
): Promise<T> {
  return withDepartmentDeactivation(env, (repository, roles) =>
    run(createDepartmentDeactivationService(repository, roles)),
  );
}
