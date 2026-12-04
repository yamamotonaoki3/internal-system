import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { personalFolders, personalItems } from "../../db/schema";
import {
  FOLDER_NAME_TAKEN_MESSAGE,
  folderNameKey,
} from "../../../shared/folder-name-rules";
import { isBlankMessageBody } from "../../../shared/message-rules";
import {
  PERSONAL_TARGET_TYPES,
  PERSONAL_UNFILED,
  personalItemSchema,
} from "../../../shared/personal-space-rules";
import { toSearchText } from "../../../shared/search-text";
import { afterCursor, toPage, type CursorPayload } from "../lib/cursor";
import { createPersonalItemCursor } from "../lib/personal-item-cursor";
import { isUlid, newUlid } from "../lib/ulid";
import { withDatabase, type Database } from "./database";
import { fromStoredBody } from "./message-body";
import {
  personalItemInsertSource,
  personalItemRegistrationExists,
  personalItemsSelect,
  type PersonalItemRegistration,
  type PersonalItemsRead,
} from "./personal-item.sql";

const folder = personalFolders;
const item = personalItems;
const folderResult = { id: folder.id, name: folder.name };
const itemIdentity = { itemId: item.id, folderId: item.folderId };

export class PersonalFolderNameTakenError extends Error {
  constructor(cause: unknown) {
    super(FOLDER_NAME_TAKEN_MESSAGE, { cause });
    this.name = "PersonalFolderNameTakenError";
  }
}

async function withUniqueFolderName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    let cause = error;
    for (let depth = 0; depth < 5 && cause instanceof Error; depth++) {
      if (
        /UNIQUE constraint failed: personal_folders\.user_id, personal_folders\.name_key(?=[:\r\n]|$)/.test(
          cause.message,
        )
      )
        throw new PersonalFolderNameTakenError(error);
      cause = cause.cause;
    }
    throw error;
  }
}

function ownFolder(userId: string, folderId: string) {
  return and(eq(folder.id, folderId), eq(folder.userId, userId));
}

function ownItem(userId: string, itemId: string) {
  return and(eq(item.id, itemId), eq(item.userId, userId));
}

const itemRowSchema = z.object({
  itemId: z.string(),
  targetId: z.string(),
  targetType: z.enum(PERSONAL_TARGET_TYPES),
  folderId: z.string().nullable(),
  registeredAt: z.string(),
  sourceStatus: z.string(),
  display: z.string().nullable(),
  storedBody: z.string().nullable(),
  destination: z.string().nullable(),
});

const EXCERPT_LENGTH = 80;

function messageExcerpt(body: string): string {
  const text = toSearchText(body).replace(/\s+/gu, " ").trim();
  const characters = Array.from(text);
  return characters.length > EXCERPT_LENGTH
    ? `${characters.slice(0, EXCERPT_LENGTH).join("")}…`
    : text;
}

function itemOf(row: unknown) {
  const { storedBody, ...item } = itemRowSchema.parse(row);
  const display = item.display === null ? null : JSON.parse(item.display);
  const body = storedBody === null ? null : fromStoredBody(storedBody);
  return personalItemSchema.parse({
    ...item,
    display:
      body === null
        ? display
        : {
            ...display,
            excerpt: messageExcerpt(body),
            hasBody: !isBlankMessageBody(body),
          },
    destination:
      item.destination === null ? null : JSON.parse(item.destination),
  });
}

function countOfFolder(userId: string) {
  return sql<number>`(SELECT count(*) FROM personal_items counted
    WHERE counted.user_id = ${userId} AND counted.folder_id = ${sql`${folder.id}`})`;
}

function itemPage(rows: unknown[], options: PersonalItemsRead) {
  return toPage(rows.map(itemOf), options.limit, ({ itemId }) =>
    createPersonalItemCursor(options.folder, { id: itemId }),
  );
}

export function createPersonalSpaceRepository(db: Database) {
  return {
    async listItems(userId: string, options: PersonalItemsRead) {
      const query = db
        .select({
          itemId: sql`result.itemId`,
          targetId: sql`result.targetId`,
          targetType: sql`result.targetType`,
          folderId: sql`result.folderId`,
          registeredAt: sql`result.registeredAt`,
          sourceStatus: sql`result.sourceStatus`,
          display: sql`result.display`,
          storedBody: sql`result.storedBody`,
          destination: sql`result.destination`,
        })
        .from(sql`(${personalItemsSelect(userId, options)}) AS result`)
        .orderBy(sql`result.itemId DESC`);
      if (options.folder === PERSONAL_UNFILED)
        return itemPage(await query, options);
      const [owned, rows] = await db.batch([
        db
          .select({ id: folder.id })
          .from(folder)
          .where(ownFolder(userId, options.folder)),
        query,
      ]);
      if (owned.length === 0) return null;
      return itemPage(rows, options);
    },

    async listFolders(
      userId: string,
      { limit, cursor }: { limit: number; cursor?: CursorPayload },
    ) {
      const query = db
        .select({
          ...folderResult,
          nameKey: folder.nameKey,
          itemCount: countOfFolder(userId),
        })
        .from(folder)
        .where(
          and(
            eq(folder.userId, userId),
            cursor &&
              afterCursor(
                { sort: folder.nameKey, id: folder.id },
                cursor,
                "asc",
              ),
          ),
        )
        .orderBy(asc(folder.nameKey), asc(folder.id))
        .limit(limit + 1);
      const [rows, unfiledItemCount] =
        cursor === undefined
          ? await db
              .batch([
                query,
                db
                  .select({ count: sql<number>`count(*)` })
                  .from(item)
                  .where(and(eq(item.userId, userId), isNull(item.folderId))),
              ])
              .then(
                ([rows, counts]) =>
                  [
                    rows,
                    z
                      .object({ count: z.number().int().nonnegative() })
                      .parse(counts[0]).count,
                  ] as const,
              )
          : ([await query, null] as const);
      const page = toPage(rows, limit, (row) => {
        if (!isUlid(row.id)) throw new Error("フォルダ ID の形式が不正です");
        return { v: row.nameKey, id: row.id };
      });
      return {
        items: page.items.map(({ id, name, itemCount }) => ({
          id,
          name,
          itemCount,
        })),
        unfiledItemCount,
        nextCursor: page.nextCursor,
      };
    },

    async registerItem(userId: string, input: PersonalItemRegistration) {
      const id = newUlid();
      const [, rows] = await db.batch([
        // 同じ対象が登録済みなら先の行とフォルダを維持する（C-72）。
        db
          .insert(item)
          .select(personalItemInsertSource(userId, id, input))
          .onConflictDoNothing({
            target: [item.userId, item.targetType, item.targetId],
          }),
        db
          .select({
            ...itemIdentity,
            targetType: item.targetType,
            targetId: item.targetId,
          })
          .from(item)
          .where(
            and(
              eq(item.userId, userId),
              eq(item.targetType, input.targetType),
              eq(item.targetId, input.targetId),
              personalItemRegistrationExists(userId, input),
            ),
          ),
      ]);
      const result = rows[0];
      return result === undefined
        ? null
        : { ...result, alreadyRegistered: result.itemId !== id };
    },

    async createFolder(userId: string, name: string) {
      const [created] = await withUniqueFolderName(() =>
        db
          .insert(folder)
          .values({ id: newUlid(), userId, name, nameKey: folderNameKey(name) })
          .returning(folderResult),
      );
      if (created === undefined)
        throw new Error("フォルダを作成した結果がありません");
      return created;
    },

    async renameFolder(
      userId: string,
      folderId: string,
      name: string,
    ): Promise<{ id: string; name: string } | null> {
      const [updated] = await withUniqueFolderName(() =>
        db
          .update(folder)
          .set({
            name,
            nameKey: folderNameKey(name),
            updatedAt: new Date().toISOString(),
          })
          .where(ownFolder(userId, folderId))
          .returning(folderResult),
      );
      return updated ?? null;
    },

    async moveItem(
      userId: string,
      itemId: string,
      folderId: string | null,
    ): Promise<{ itemId: string; folderId: string | null } | null> {
      const permitted =
        folderId === null
          ? undefined
          : sql`EXISTS (SELECT 1 FROM personal_folders pf
        WHERE pf.id = ${folderId} AND pf.user_id = ${userId})`;
      const [updated] = await db
        .update(item)
        .set({ folderId })
        .where(and(ownItem(userId, itemId), permitted))
        .returning(itemIdentity);
      return updated ?? null;
    },

    async deleteFolder(userId: string, folderId: string) {
      const [, deleted] = await db.batch([
        db
          .update(item)
          .set({ folderId: null })
          .where(and(eq(item.userId, userId), eq(item.folderId, folderId))),
        db
          .delete(folder)
          .where(ownFolder(userId, folderId))
          .returning({ id: folder.id }),
      ]);
      return deleted.length > 0;
    },

    async deleteItem(userId: string, itemId: string) {
      const result = await db
        .delete(item)
        .where(ownItem(userId, itemId))
        .returning({ id: item.id });
      return result.length > 0;
    },
  };
}

export type PersonalSpaceRepository = ReturnType<
  typeof createPersonalSpaceRepository
>;

export function withPersonalSpace<T>(
  env: Env,
  run: (repository: PersonalSpaceRepository) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createPersonalSpaceRepository(db)));
}
