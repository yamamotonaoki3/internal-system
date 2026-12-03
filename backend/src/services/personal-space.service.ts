import { FOLDER_NAME_TAKEN_MESSAGE } from "../../../shared/folder-name-rules";
import type { PersonalTargetType } from "../../../shared/personal-space-rules";
import {
  PersonalFolderNameTakenError,
  withPersonalSpace,
  type PersonalSpaceRepository,
} from "../db/personal-space.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import type { Scope } from "../lib/authorization";
import type { CursorPayload } from "../lib/cursor";
import { createLogger } from "../lib/logger/logger";
import { readPersonalItemCursor } from "../lib/personal-item-cursor";
import { createAppAuthorizer } from "./authorizer";

type Actor = { userId: string; traceId: string };
type Dependencies = { authorizer: ReturnType<typeof createAppAuthorizer> };
type PageOptions = { limit: number; cursor?: CursorPayload };
const company: Scope = { type: "company" };

function requireFound<T>(value: T | null): T {
  if (value === null) throw new AppError("NOT_FOUND", "対象が見つかりません");
  return value;
}

async function withFolderName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof PersonalFolderNameTakenError)
      throw new AppError(
        "CONFLICT",
        FOLDER_NAME_TAKEN_MESSAGE,
        {},
        { cause: error },
      );
    throw error;
  }
}

export function createPersonalSpaceService(
  repository: PersonalSpaceRepository,
  { authorizer }: Dependencies,
) {
  const authorize = ({ userId }: Actor) =>
    authorizer.authorize({ userId }, "perm.personal_space.manage.own", company);

  async function roomPermissions(userId: string) {
    const [includeDirect, includeCase] = await Promise.all([
      authorizer.can({ userId }, "perm.dm.message.view", company),
      authorizer.can({ userId }, "perm.case.view", company),
    ]);
    return { includeDirect, includeCase };
  }

  return {
    async listItems(
      actor: Actor,
      { folder, cursor, limit }: PageOptions & { folder: string },
    ) {
      await authorize(actor);
      const boundary =
        cursor === undefined
          ? {}
          : { beforeId: readPersonalItemCursor(cursor, folder) };
      return requireFound(
        await repository.listItems(actor.userId, {
          folder,
          limit,
          ...boundary,
          ...(await roomPermissions(actor.userId)),
        }),
      );
    },
    async listFolders(actor: Actor, input: PageOptions) {
      await authorize(actor);
      if (input.cursor !== undefined && typeof input.cursor.v !== "string")
        throw new AppError("VALIDATION_ERROR", "入力内容を確かめてください", {
          fields: ["cursor"],
        });
      return repository.listFolders(actor.userId, input);
    },
    async registerItem(
      actor: Actor,
      input: {
        targetType: PersonalTargetType;
        targetId: string;
        folderId?: string | null;
      },
    ) {
      await authorize(actor);
      return requireFound(
        await repository.registerItem(actor.userId, {
          ...input,
          folderId: input.folderId ?? null,
          ...(await roomPermissions(actor.userId)),
        }),
      );
    },
    async createFolder(actor: Actor, name: string) {
      await authorize(actor);
      return withFolderName(() => repository.createFolder(actor.userId, name));
    },
    async renameFolder(actor: Actor, id: string, name: string) {
      await authorize(actor);
      return requireFound(
        await withFolderName(() =>
          repository.renameFolder(actor.userId, id, name),
        ),
      );
    },
    async moveItem(actor: Actor, id: string, folderId: string | null) {
      await authorize(actor);
      return requireFound(
        await repository.moveItem(actor.userId, id, folderId),
      );
    },
    async deleteFolder(actor: Actor, id: string) {
      await authorize(actor);
      if (!(await repository.deleteFolder(actor.userId, id)))
        throw new AppError("NOT_FOUND", "対象が見つかりません");
    },
    async deleteItem(actor: Actor, id: string) {
      await authorize(actor);
      if (!(await repository.deleteItem(actor.userId, id)))
        throw new AppError("NOT_FOUND", "対象が見つかりません");
    },
  };
}

export function withPersonalSpaceService<T>(
  env: Env,
  actor: Actor,
  run: (service: ReturnType<typeof createPersonalSpaceService>) => Promise<T>,
): Promise<T> {
  return withPersonalSpace(env, (repository) =>
    withRoleAssignments(env, (roles) =>
      run(
        createPersonalSpaceService(repository, {
          authorizer: createAppAuthorizer(roles, {
            logger: createLogger({
              traceId: actor.traceId,
              userId: actor.userId,
            }),
          }),
        }),
      ),
    ),
  );
}
