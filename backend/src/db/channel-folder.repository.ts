import { eq } from "drizzle-orm";
import {
  channelFolders,
  channelFolderItems,
  channels,
  departments,
  users,
} from "../../db/schema";
import { FOLDER_NAME_TAKEN_MESSAGE } from "../../../shared/folder-name-rules";
import { PAGE_LIMIT, toPage, type CursorPayload } from "../lib/cursor";
import { isUlid } from "../lib/ulid";
import {
  folderChannelsQuery,
  folderColumns,
  folderCreateStatements,
  folderDeleteStatements,
  folderListQuery,
  folderMoveStatements,
  folderNeighborQuery,
  folderPutStatements,
  folderRemoveStatements,
  folderRenameStatements,
  type FolderCreateInput,
  type FolderRenameInput,
  type FolderWriteInput,
  type FolderChannelInput,
  type FolderMoveInput,
} from "./channel-folder.sql";
import { withDatabase, type Database } from "./database";

type FolderSummary = Pick<
  typeof channelFolders.$inferSelect,
  "id" | "name" | "sortOrder" | "version"
>;
type FolderRow = FolderSummary & { departmentId: string | null };
type ChannelRow = Pick<
  typeof channels.$inferSelect,
  "departmentId" | "purpose" | "deletedAt"
> & { id: string };

export class FolderNameTakenError extends Error {
  constructor(options?: ErrorOptions) {
    super(FOLDER_NAME_TAKEN_MESSAGE, options);
    this.name = "FolderNameTakenError";
  }
}
export class ChannelFolderConflictError extends Error {
  constructor(options?: ErrorOptions) {
    super("フォルダの状態が変わりました", options);
    this.name = "ChannelFolderConflictError";
  }
}

type Constraint = { kind: "unique" | "not_null"; target: string };

function constraintOf(error: unknown): Constraint | null {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const match = /(UNIQUE|NOT NULL) constraint failed: ([^:\r\n]+)/i.exec(
      current.message,
    );
    if (match !== null)
      return {
        kind: match[1]?.toUpperCase() === "UNIQUE" ? "unique" : "not_null",
        target: match[2]?.trim() ?? "",
      };
    current = current.cause;
  }
  return null;
}

function translateError(error: unknown): unknown {
  const constraint = constraintOf(error);
  if (constraint === null) return error;
  if (
    constraint.kind === "unique" &&
    constraint.target === "channel_folders.scope_key, channel_folders.name_key"
  )
    return new FolderNameTakenError({ cause: error });
  if (
    (constraint.kind === "not_null" &&
      constraint.target === "channel_folders.version") ||
    (constraint.kind === "unique" &&
      constraint.target ===
        "channel_folders.scope_key, channel_folders.sort_order")
  )
    return new ChannelFolderConflictError({ cause: error });
  return error;
}

async function runBatch<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw translateError(error);
  }
}

function cursorFor(
  scope: string | null,
  row: { id: string; sortOrder: number },
): CursorPayload {
  if (!isUlid(row.id)) throw new Error("フォルダIDが不正です");
  return {
    v: `${scope ?? "company"}:${String(row.sortOrder).padStart(10, "0")}`,
    id: row.id,
  };
}

export function createChannelFolderRepository(db: Database) {
  async function findFolder(id: string): Promise<FolderRow | null> {
    const rows = await db
      .select({ ...folderColumns, departmentId: channelFolders.departmentId })
      .from(channelFolders)
      .where(eq(channelFolders.id, id))
      .limit(1);
    return rows[0] ?? null;
  }
  return {
    findFolder,
    async findDepartment(
      id: string,
    ): Promise<{ id: string; isActive: boolean } | null> {
      const rows = await db
        .select({ id: departments.id, isActive: departments.isActive })
        .from(departments)
        .where(eq(departments.id, id))
        .limit(1);
      return rows[0] ?? null;
    },
    async findChannel(id: string): Promise<ChannelRow | null> {
      const rows = await db
        .select({
          id: channels.roomId,
          departmentId: channels.departmentId,
          purpose: channels.purpose,
          deletedAt: channels.deletedAt,
        })
        .from(channels)
        .where(eq(channels.roomId, id))
        .limit(1);
      return rows[0] ?? null;
    },
    async findChannelFolder(id: string): Promise<{ folderId: string } | null> {
      const rows = await db
        .select({ folderId: channelFolderItems.folderId })
        .from(channelFolderItems)
        .where(eq(channelFolderItems.channelId, id))
        .limit(1);
      return rows[0] ?? null;
    },
    async findNeighbor(
      folder: { id: string; departmentId: string | null; sortOrder: number },
      direction: "up" | "down",
    ): Promise<FolderRow | null> {
      return (await folderNeighborQuery(db, folder, direction))[0] ?? null;
    },
    async isUserActive(id: string): Promise<boolean> {
      const rows = await db
        .select({ isActive: users.isActive })
        .from(users)
        .where(eq(users.id, id))
        .limit(1);
      return rows[0]?.isActive ?? false;
    },
    async list(
      actorId: string,
      departmentId: string | null,
      options: {
        view: "normal" | "manage";
        limit: number;
        cursor?: CursorPayload;
      },
    ) {
      // 同じ batch のスナップショットで両方を読む。いずれの SELECT にも、その時点の資格が入る。
      const [folders, channelRows] = await db.batch([
        folderListQuery(db, actorId, departmentId, options),
        folderChannelsQuery(db, actorId, departmentId, options.view),
      ]);
      const page = toPage(folders, options.limit, (row) =>
        cursorFor(departmentId, row),
      );
      const byFolder = new Map<
        string,
        Omit<(typeof channelRows)[number], "folderId">[]
      >();
      const unfiled = [];
      for (const { folderId, ...channel } of channelRows) {
        if (folderId === null) unfiled.push(channel);
        else {
          const items = byFolder.get(folderId) ?? [];
          items.push(channel);
          byFolder.set(folderId, items);
        }
      }
      return {
        items: page.items.map((folder) => ({
          ...folder,
          channels: byFolder.get(folder.id) ?? [],
        })),
        unfiledChannels: options.cursor === undefined ? unfiled : [],
        nextCursor: page.nextCursor,
      };
    },
    async create(input: FolderCreateInput): Promise<FolderSummary | null> {
      const [, rows] = await runBatch(() =>
        db.batch(folderCreateStatements(db, input)),
      );
      return rows[0] ?? null;
    },
    async rename(input: FolderRenameInput): Promise<FolderSummary | null> {
      const [, , rows] = await runBatch(() =>
        db.batch(folderRenameStatements(db, input)),
      );
      return rows[0] ?? null;
    },
    async delete(input: FolderWriteInput): Promise<boolean> {
      const [, , rows] = await runBatch(() =>
        db.batch(folderDeleteStatements(db, input)),
      );
      return rows.length > 0;
    },
    async putChannel(input: FolderChannelInput): Promise<boolean> {
      const [, rows] = await runBatch(() =>
        db.batch(folderPutStatements(db, input)),
      );
      return rows.length > 0;
    },
    async removeChannel(input: FolderChannelInput): Promise<boolean> {
      const [, rows] = await runBatch(() =>
        db.batch(folderRemoveStatements(db, input)),
      );
      return rows.length > 0;
    },
    async move(
      input: FolderMoveInput,
    ): Promise<{ items: FolderSummary[] } | null> {
      const folder = await findFolder(input.folderId);
      if (folder === null) return null;
      const neighbor = await findFolder(input.neighborId);
      const [, , , , moved] = await runBatch(() =>
        db.batch(
          folderMoveStatements(db, input, folder, neighbor?.sortOrder ?? 0),
        ),
      );
      if (moved.length === 0) return null;
      const rows = await folderListQuery(
        db,
        input.actorId,
        folder.departmentId,
        { view: "manage", limit: PAGE_LIMIT.default },
      );
      return { items: rows.slice(0, PAGE_LIMIT.default) };
    },
  };
}

export type ChannelFolderRepository = ReturnType<
  typeof createChannelFolderRepository
>;

export function withChannelFolders<T>(
  env: Env,
  run: (repository: ChannelFolderRepository) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createChannelFolderRepository(db)));
}
