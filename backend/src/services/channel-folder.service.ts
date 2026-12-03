import { FOLDER_NAME_TAKEN_MESSAGE } from "../../../shared/folder-name-rules";
import {
  withChannelFolders,
  ChannelFolderConflictError,
  FolderNameTakenError,
  type ChannelFolderRepository,
} from "../db/channel-folder.repository";
import {
  withRoleAssignments,
  type RoleAssignmentRepository,
} from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { readChannelFolderCursor } from "../lib/channel-folder-cursor";
import type { CursorPayload } from "../lib/cursor";
import { createLogger } from "../lib/logger/logger";
import { newUlid } from "../lib/ulid";
import { createAppAuthorizer } from "./authorizer";
import { resolvePermissions } from "./permission-resolver";

export type ChannelFolderActor = { userId: string; traceId: string };
type Dependencies = {
  authorizer?: Pick<ReturnType<typeof createAppAuthorizer>, "authorize">;
  roleAssignments: RoleAssignmentRepository;
};
type Folder = NonNullable<
  Awaited<ReturnType<ChannelFolderRepository["findFolder"]>>
>;
const PERMISSION = "perm.channel.folder.manage";
const VERSION_MESSAGE = "ほかの人が先に変更しました。読み込み直してください";
const COLLISION_MESSAGE = "ほかの操作と重なりました。もう一度お試しください";
const scopeOf = (departmentId: string | null) =>
  departmentId === null
    ? { type: "company" as const }
    : { type: "department" as const, departmentId };

function assertVersion(folder: Folder, version: number): void {
  if (folder.version !== version)
    throw new AppError("CONFLICT", VERSION_MESSAGE);
}

export function createChannelFolderService(
  repository: ChannelFolderRepository,
  deps: Dependencies,
) {
  const authorizerFor = (actor: ChannelFolderActor) =>
    deps.authorizer ??
    createAppAuthorizer(deps.roleAssignments, {
      logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
    });
  const authorize = (actor: ChannelFolderActor, departmentId: string | null) =>
    authorizerFor(actor).authorize(
      { userId: actor.userId },
      PERMISSION,
      scopeOf(departmentId),
    );

  async function canManage(
    actor: ChannelFolderActor,
    departmentId: string | null,
  ): Promise<boolean> {
    const found = await deps.roleAssignments.findByUserId(actor.userId);
    return (
      found !== null &&
      resolvePermissions(
        found.user,
        found.assignments,
        scopeOf(departmentId),
      ).has(PERMISSION)
    );
  }
  async function requireDepartment(departmentId: string | null): Promise<void> {
    if (
      departmentId !== null &&
      (await repository.findDepartment(departmentId)) === null
    )
      throw new AppError("NOT_FOUND", "部署が見つかりません");
  }
  async function requireFolder(folderId: string): Promise<Folder> {
    const folder = await repository.findFolder(folderId);
    if (folder === null)
      throw new AppError("NOT_FOUND", "フォルダが見つかりません");
    return folder;
  }
  async function managedFolder(
    actor: ChannelFolderActor,
    folderId: string,
  ): Promise<Folder> {
    const folder = await requireFolder(folderId);
    await authorize(actor, folder.departmentId);
    return folder;
  }
  async function requireChannel(
    departmentId: string | null,
    channelId: string,
  ): Promise<void> {
    const channel = await repository.findChannel(channelId);
    if (
      channel === null ||
      channel.departmentId !== departmentId ||
      channel.deletedAt !== null ||
      channel.purpose === "case"
    )
      throw new AppError("NOT_FOUND", "チャンネルが見つかりません");
    if (channel.purpose === "announcement")
      throw new AppError(
        "CONFLICT",
        "お知らせのチャンネルはフォルダに入れられません",
      );
  }
  async function requireMembership(
    folderId: string,
    channelId: string,
  ): Promise<void> {
    if ((await repository.findChannelFolder(channelId))?.folderId !== folderId)
      throw new AppError("NOT_FOUND", "チャンネルが見つかりません");
  }
  async function recheckActor(actor: ChannelFolderActor): Promise<void> {
    if (!(await repository.isUserActive(actor.userId)))
      throw new AppError("UNAUTHENTICATED", "ログインしてください");
  }
  async function recheckFolder(
    actor: ChannelFolderActor,
    folderId: string,
  ): Promise<Folder> {
    await recheckActor(actor);
    return managedFolder(actor, folderId);
  }
  const writeInput = (actor: ChannelFolderActor, folderId: string) => ({
    actorId: actor.userId,
    traceId: actor.traceId,
    folderId,
  });

  /** 未知の DB エラーは読み直しで置き換えず、元の例外をそのまま上へ渡す。 */
  async function attempt<T>(
    run: () => Promise<T>,
    recheck: (conflict?: ChannelFolderConflictError) => Promise<never>,
  ): Promise<NonNullable<T>> {
    let result: T;
    try {
      result = await run();
    } catch (error) {
      if (error instanceof FolderNameTakenError)
        throw new AppError("CONFLICT", FOLDER_NAME_TAKEN_MESSAGE, undefined, {
          cause: error,
        });
      if (error instanceof ChannelFolderConflictError) return recheck(error);
      throw error;
    }
    if (result === null || result === false) return recheck();
    return result as NonNullable<T>;
  }
  function unexplained(conflict?: ChannelFolderConflictError): never {
    if (conflict !== undefined)
      throw new AppError("CONFLICT", VERSION_MESSAGE, undefined, {
        cause: conflict,
      });
    throw new Error("フォルダの更新が0行でしたが、原因を特定できませんでした");
  }

  return {
    async assertCanManageScope(
      actor: ChannelFolderActor,
      departmentId: string | null,
    ): Promise<void> {
      await requireDepartment(departmentId);
      await authorize(actor, departmentId);
    },
    async assertCanManageFolder(
      actor: ChannelFolderActor,
      folderId: string,
    ): Promise<void> {
      await managedFolder(actor, folderId);
    },
    async list(
      actor: ChannelFolderActor,
      departmentId: string | null,
      options: {
        view: "normal" | "manage";
        limit: number;
        cursor?: CursorPayload;
      },
    ) {
      await requireDepartment(departmentId);
      if (options.view === "manage") await authorize(actor, departmentId);
      if (options.cursor !== undefined)
        readChannelFolderCursor(options.cursor, departmentId);
      const page = await repository.list(actor.userId, departmentId, options);
      let allowed: boolean;
      if (options.view === "manage") {
        allowed = true;
        if (
          page.items.length === 0 &&
          page.unfiledChannels.length === 0 &&
          !(await canManage(actor, departmentId))
        )
          throw new AppError("FORBIDDEN", "この操作を行う権限がありません");
      } else allowed = await canManage(actor, departmentId);
      return { ...page, canManage: allowed };
    },
    async create(
      actor: ChannelFolderActor,
      departmentId: string | null,
      input: { name: string },
    ) {
      await requireDepartment(departmentId);
      await authorize(actor, departmentId);
      return attempt(
        () =>
          repository.create({
            actorId: actor.userId,
            traceId: actor.traceId,
            id: newUlid(),
            departmentId,
            name: input.name,
          }),
        async (conflict) => {
          await recheckActor(actor);
          await requireDepartment(departmentId);
          await authorize(actor, departmentId);
          if (conflict !== undefined)
            throw new AppError("CONFLICT", COLLISION_MESSAGE, undefined, {
              cause: conflict,
            });
          return unexplained();
        },
      );
    },
    async rename(
      actor: ChannelFolderActor,
      folderId: string,
      input: { name: string; version: number },
    ) {
      const folder = await managedFolder(actor, folderId);
      assertVersion(folder, input.version);
      return attempt(
        () => repository.rename({ ...writeInput(actor, folderId), ...input }),
        async (conflict) => {
          assertVersion(await recheckFolder(actor, folderId), input.version);
          return unexplained(conflict);
        },
      );
    },
    async delete(actor: ChannelFolderActor, folderId: string): Promise<void> {
      await managedFolder(actor, folderId);
      await attempt(
        () => repository.delete(writeInput(actor, folderId)),
        async (conflict) => {
          await recheckFolder(actor, folderId);
          return unexplained(conflict);
        },
      );
    },
    async putChannel(
      actor: ChannelFolderActor,
      folderId: string,
      channelId: string,
    ): Promise<void> {
      const folder = await managedFolder(actor, folderId);
      await requireChannel(folder.departmentId, channelId);
      await attempt(
        () =>
          repository.putChannel({ ...writeInput(actor, folderId), channelId }),
        async (conflict) => {
          const current = await recheckFolder(actor, folderId);
          await requireChannel(current.departmentId, channelId);
          return unexplained(conflict);
        },
      );
    },
    async removeChannel(
      actor: ChannelFolderActor,
      folderId: string,
      channelId: string,
    ): Promise<void> {
      await managedFolder(actor, folderId);
      await requireMembership(folderId, channelId);
      await attempt(
        () =>
          repository.removeChannel({
            ...writeInput(actor, folderId),
            channelId,
          }),
        async (conflict) => {
          await recheckFolder(actor, folderId);
          await requireMembership(folderId, channelId);
          return unexplained(conflict);
        },
      );
    },
    async move(
      actor: ChannelFolderActor,
      folderId: string,
      input: { direction: "up" | "down"; version: number },
    ) {
      const folder = await managedFolder(actor, folderId);
      assertVersion(folder, input.version);
      const neighbor = await repository.findNeighbor(folder, input.direction);
      if (neighbor === null)
        throw new AppError("CONFLICT", "これ以上動かせません");
      const result = await attempt(
        () =>
          repository.move({
            ...writeInput(actor, folderId),
            ...input,
            neighborId: neighbor.id,
            neighborVersion: neighbor.version,
          }),
        async (conflict) => {
          const current = await recheckFolder(actor, folderId);
          assertVersion(current, input.version);
          const latest = await repository.findNeighbor(
            current,
            input.direction,
          );
          if (
            latest === null ||
            latest.id !== neighbor.id ||
            latest.version !== neighbor.version ||
            latest.sortOrder !== neighbor.sortOrder
          )
            throw new AppError("CONFLICT", VERSION_MESSAGE);
          return unexplained(conflict);
        },
      );
      return {
        items: result.items.map(({ id, sortOrder, version }) => ({
          id,
          sortOrder,
          version,
        })),
      };
    },
  };
}

export type ChannelFolderService = ReturnType<
  typeof createChannelFolderService
>;
export function withChannelFolderService<T>(
  env: Env,
  run: (service: ChannelFolderService) => Promise<T>,
): Promise<T> {
  return withChannelFolders(env, (repository) =>
    withRoleAssignments(env, (roleAssignments) =>
      run(createChannelFolderService(repository, { roleAssignments })),
    ),
  );
}
