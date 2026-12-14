import {
  DepartmentDeactivationAuthorityChanged,
  REASSIGNMENT_TARGET_LIMIT,
  ReassignmentDestinationMissing,
  reassignmentKinds,
  withDepartmentDeactivation,
  type DepartmentDeactivationRepository,
  type DepartmentReassignmentInput,
} from "../db/department-deactivation.repository";
import {
  DepartmentConflictError,
  type ConflictReason,
} from "../db/department.repository";
import type { RoleAssignmentRepository } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import type { CursorPayload } from "../lib/cursor";
import { createLogger } from "../lib/logger/logger";
import { createAppAuthorizer } from "./authorizer";
import { assertRecentReauth } from "./credentials.service";
import type { DepartmentActor } from "./department.service";

export { reassignmentKinds };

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
  target_inactive: "付け替え先の部署が無効になりました。選び直してください",
  targets_changed: "付け替えの対象が変わりました。一覧を読み込み直してください",
  no_targets: "付け替える案件・申請はありません",
  too_many_targets: `付け替える案件・申請が${REASSIGNMENT_TARGET_LIMIT}件を超えるため、この部署は付け替えできません`,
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

  function rejectError(actor: DepartmentActor, error: unknown): Promise<never> {
    if (error instanceof DepartmentDeactivationAuthorityChanged)
      return denyAccess(actor);
    if (error instanceof ReassignmentDestinationMissing)
      throw new AppError(
        "VALIDATION_ERROR",
        "付け替え先の部署が見つかりません",
        {
          fields: [error.field],
        },
        { cause: error },
      );
    const message =
      error instanceof DepartmentConflictError
        ? messages[error.reason]
        : undefined;
    if (message !== undefined)
      throw new AppError("CONFLICT", message, {}, { cause: error });
    throw error;
  }

  return {
    async status(actor: DepartmentActor, id: string) {
      await authorize(actor);
      const result = await repository.status(id, actor.userId);
      if (result.kind === "found") return result.status;
      return rejectStatus(actor, result.kind);
    },
    async reassignmentTargets(
      actor: DepartmentActor,
      id: string,
      query: { limit: number; cursor?: CursorPayload },
    ) {
      await authorize(actor);
      if (
        query.cursor &&
        !reassignmentKinds.some((kind) => kind === query.cursor?.v)
      )
        throw new AppError("VALIDATION_ERROR", "入力内容を確かめてください", {
          fields: ["cursor"],
        });
      const result = await repository
        .reassignmentTargets(id, actor.userId, query)
        .catch((error: unknown) => rejectError(actor, error));
      if (result.kind === "found") return result.page;
      return rejectStatus(actor, result.kind);
    },
    async reassign(
      actor: DepartmentActor,
      id: string,
      input: DepartmentReassignmentInput & { version: number },
    ) {
      await authorize(actor);
      const now = new Date();
      assertRecentReauth(actor.reauthenticatedAt, now);
      if (input.toDepartmentId === id)
        throw new AppError("VALIDATION_ERROR", "元の部署以外を選んでください", {
          fields: ["toDepartmentId"],
        });
      const choices = new Set(
        input.overrides.map((choice) => `${choice.kind}:${choice.id}`),
      );
      if (
        choices.size !== input.overrides.length ||
        input.overrides.some((choice) => choice.toDepartmentId === id)
      )
        throw new AppError(
          "VALIDATION_ERROR",
          "行ごとの付け替え先を確かめてください",
          { fields: ["overrides"] },
        );
      try {
        const result = await repository.reassign({
          ...input,
          id,
          actorId: actor.userId,
          traceId: actor.traceId,
          now: now.toISOString(),
        });
        if (typeof result !== "string") return result;
        return rejectStatus(actor, result);
      } catch (error) {
        return rejectError(actor, error);
      }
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
        return rejectError(actor, error);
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
