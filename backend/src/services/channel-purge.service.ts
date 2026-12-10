import {
  withChannelPurges,
  type ChannelPurgeRepository,
} from "../db/channel-purge.repository";
import { ChannelManageConflictError } from "../db/channel.repository";
import {
  withRoleAssignments,
  type RoleAssignmentRepository,
} from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { CHANNEL_DELETING_MESSAGE, purgeDecision } from "../lib/channel-rules";
import { createLogger } from "../lib/logger/logger";
import { createAppAuthorizer } from "./authorizer";
import { assertRecentReauth } from "./credentials.service";
import { REQUEST_PURGE_BUDGET, runChannelPurge } from "./channel-purge-runner";
import type {
  ChannelManageActor,
  ChannelManageReauthActor,
} from "./channel-manage.service";

type Authorizer = Pick<ReturnType<typeof createAppAuthorizer>, "authorize">;

const CONFLICT_MESSAGES = {
  not_purgeable: "このチャンネルは削除できません",
  deleting: CHANNEL_DELETING_MESSAGE,
  restored: "復元されたため削除しませんでした",
  not_archived: "アーカイブしていないチャンネルは削除できません",
  version: "ほかの人が先に変更しました。読み込み直してください",
} as const;

export function createChannelPurgeService(
  repository: Pick<
    ChannelPurgeRepository,
    "findForPurge" | "isUserActive" | "markDeleting"
  >,
  authorizerFor: (actor: ChannelManageActor) => Authorizer,
) {
  const assertCanPurge = (actor: ChannelManageActor) =>
    authorizerFor(actor).authorize(
      { userId: actor.userId },
      "perm.deleted.purge",
      { type: "company" },
    );

  async function assertPurgeable(roomId: string, version: number) {
    const reason = purgeDecision(
      await repository.findForPurge(roomId),
      version,
    );
    if (reason === "not_found")
      throw new AppError("NOT_FOUND", "チャンネルが見つかりません");
    if (reason !== "allowed")
      throw new AppError("CONFLICT", CONFLICT_MESSAGES[reason], { reason });
  }

  async function recheck(
    actor: ChannelManageActor,
    roomId: string,
    version: number,
    cause?: unknown,
  ): Promise<never> {
    if (!(await repository.isUserActive(actor.userId)))
      throw new AppError("UNAUTHENTICATED", "ログインしてください");
    await assertCanPurge(actor);
    await assertPurgeable(roomId, version);
    throw new Error("チャンネルの削除を確定できなかった原因が特定できません", {
      cause,
    });
  }

  return {
    assertCanPurge,
    async purge(
      actor: ChannelManageReauthActor,
      roomId: string,
      input: { version: number; reason: string },
    ) {
      assertRecentReauth(actor.reauthenticatedAt);
      await assertPurgeable(roomId, input.version);
      let marked: boolean;
      try {
        marked = await repository.markDeleting({
          ...input,
          roomId,
          actorId: actor.userId,
          traceId: actor.traceId,
        });
      } catch (error) {
        if (!(error instanceof ChannelManageConflictError)) throw error;
        return recheck(actor, roomId, input.version, error);
      }
      if (!marked) return recheck(actor, roomId, input.version);
      return { id: roomId, state: "deleting" as const };
    },
  };
}

function authorizerFor(
  roles: RoleAssignmentRepository,
  actor: ChannelManageActor,
) {
  return createAppAuthorizer(roles, {
    logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
  });
}

export function withChannelPurgeService<T>(
  env: Env,
  run: (service: ReturnType<typeof createChannelPurgeService>) => Promise<T>,
) {
  return withChannelPurges(env, (repository) =>
    withRoleAssignments(env, (roles) =>
      run(
        createChannelPurgeService(repository, (actor) =>
          authorizerFor(roles, actor),
        ),
      ),
    ),
  );
}

export function continueChannelPurge(
  env: Env,
  roomId: string,
  schedule: (promise: Promise<void>) => void,
) {
  const logger = createLogger();
  schedule(
    runChannelPurge(env, roomId, REQUEST_PURGE_BUDGET, logger).catch(
      (error: unknown) => {
        // ランナーで付けた段と分類を出す。元の原因は cause に保持され、ログには展開されない。
        logger.error("channel-purge：確定後の処理に失敗した", {
          roomId,
          error,
        });
      },
    ),
  );
}
