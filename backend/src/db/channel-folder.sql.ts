// 読み取りも書き込みも、その文を実行する時点の割り当てで範囲を絞る。
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { channelFolders, channelFolderItems, channels } from "../../db/schema";
import { folderNameKey } from "../../../shared/folder-name-rules";
import { readChannelFolderCursor } from "../lib/channel-folder-cursor";
import { afterCursor, type CursorPayload } from "../lib/cursor";
import { ROLE_IDS } from "../lib/permissions";
import {
  auditLogInsert,
  auditLogInsertWithDetailSql,
} from "./audit-log.repository";
import type { Database } from "./database";
import { roomViewableBy } from "./room-visibility.sql";

/** R-74 の SQL 版。部署の有効性では絞らず、操作者の有効性と現在の割り当てを見る。 */
export function channelFolderManagerSql(
  actorId: string,
  departmentId: string | null | SQLWrapper,
): SQL {
  return sql`EXISTS (SELECT 1 FROM users a WHERE a.id = ${actorId} AND a.is_active = 1)
    AND EXISTS (SELECT 1 FROM user_role_assignments r WHERE r.user_id = ${actorId}
      AND ((r.role_id = ${ROLE_IDS.globalAdmin} AND r.scope_type = 'company')
        OR (r.role_id = ${ROLE_IDS.owner} AND r.scope_type = 'department'
          AND ${departmentId} IS NOT NULL AND r.department_id = ${departmentId})))`;
}

/** 索引の生成列で比較する。空文字は利用者の値でなく、会社直属の固定のキー。 */
function folderScope(departmentId: string | null): SQL {
  return sql`${channelFolders.scopeKey} = ${departmentId ?? ""}`;
}

export const folderColumns = {
  id: channelFolders.id,
  name: channelFolders.name,
  sortOrder: channelFolders.sortOrder,
  version: channelFolders.version,
};

type FolderListOptions = {
  view: "normal" | "manage";
  limit: number;
  cursor?: CursorPayload;
};

function folderListCondition(
  actorId: string,
  departmentId: string | null,
  options: FolderListOptions,
) {
  return and(
    folderScope(departmentId),
    options.view === "manage"
      ? channelFolderManagerSql(actorId, departmentId)
      : undefined,
    options.cursor === undefined
      ? undefined
      : afterCursor(
          { sort: channelFolders.sortOrder, id: channelFolders.id },
          readChannelFolderCursor(options.cursor, departmentId),
          "asc",
        ),
  );
}

export function folderListQuery(
  db: Database,
  actorId: string,
  departmentId: string | null,
  options: FolderListOptions,
) {
  return (
    db
      .select(folderColumns)
      .from(channelFolders)
      .where(folderListCondition(actorId, departmentId, options))
      // sort_order は範囲内で一意なので、ID の追加のソートは不要。
      .orderBy(asc(channelFolders.sortOrder))
      .limit(options.limit + 1)
  );
}

export function folderChannelsQuery(
  db: Database,
  actorId: string,
  departmentId: string | null,
  options: FolderListOptions,
) {
  const pageFolderIds = db
    .select({ id: channelFolders.id })
    .from(channelFolders)
    .where(folderListCondition(actorId, departmentId, options))
    .orderBy(asc(channelFolders.sortOrder))
    .limit(options.limit);
  return db
    .select({
      id: channels.roomId,
      name: channels.name,
      visibility: channels.visibility,
      purpose: channels.purpose,
      joined:
        sql<boolean>`EXISTS (SELECT 1 FROM channel_members m JOIN users u ON u.id = m.user_id
      WHERE m.channel_id = ${channels.roomId} AND m.user_id = ${actorId} AND u.is_active = 1)`.mapWith(
          Boolean,
        ),
      folderId: channelFolderItems.folderId,
    })
    .from(channels)
    .leftJoin(
      channelFolderItems,
      eq(channelFolderItems.channelId, channels.roomId),
    )
    .where(
      and(
        sql`${channels.departmentId} IS ${departmentId}`,
        sql`${channels.deletedAt} IS NULL AND ${channels.purpose} <> 'case'`,
        options.view === "manage"
          ? channelFolderManagerSql(actorId, departmentId)
          : roomViewableBy(channels.roomId, actorId),
        or(
          inArray(channelFolderItems.folderId, pageFolderIds),
          options.cursor === undefined
            ? isNull(channelFolderItems.folderId)
            : undefined,
        ),
      ),
    )
    .orderBy(asc(channels.nameNormalized), asc(channels.roomId));
}

export function folderNeighborQuery(
  db: Database,
  folder: { id: string; departmentId: string | null; sortOrder: number },
  direction: "up" | "down",
) {
  const compare = direction === "up" ? lt : gt;
  const order = direction === "up" ? desc : asc;
  return db
    .select({ ...folderColumns, departmentId: channelFolders.departmentId })
    .from(channelFolders)
    .where(
      and(
        folderScope(folder.departmentId),
        compare(channelFolders.sortOrder, folder.sortOrder),
      ),
    )
    .orderBy(order(channelFolders.sortOrder))
    .limit(1);
}

type ActorInput = { actorId: string; traceId: string };
export type FolderWriteInput = ActorInput & { folderId: string };
export type FolderCreateInput = ActorInput & {
  id: string;
  departmentId: string | null;
  name: string;
};
export type FolderRenameInput = FolderWriteInput & {
  name: string;
  version: number;
};
export type FolderChannelInput = FolderWriteInput & { channelId: string };
export type FolderMoveInput = FolderWriteInput & {
  version: number;
  direction: "up" | "down";
  neighborId: string;
  neighborVersion: number;
};

function folderMatches(input: FolderWriteInput, extra: SQL = sql`1 = 1`): SQL {
  return sql`EXISTS (SELECT 1 FROM channel_folders f WHERE f.id = ${input.folderId}
    AND ${channelFolderManagerSql(input.actorId, sql`f.department_id`)} AND ${extra})`;
}

function assertStatement(db: Database, folderId: string, condition: SQL) {
  return db
    .update(channelFolders)
    .set({
      version: sql`CASE WHEN ${condition} THEN ${channelFolders.version} ELSE NULL END`,
    })
    .where(eq(channelFolders.id, folderId));
}

function audit(
  db: Database,
  input: FolderWriteInput,
  action:
    | "channel_folder.rename"
    | "channel_folder.channel_remove"
    | "channel_folder.move",
  condition: SQL,
  detail: Record<string, string | number | null>,
) {
  return auditLogInsert(
    db,
    {
      actorId: input.actorId,
      action,
      targetType: "channel_folder",
      targetId: input.folderId,
      traceId: input.traceId,
      result: "success",
      detail,
    },
    { onlyWhen: condition },
  );
}

export function folderCreateStatements(db: Database, input: FolderCreateInput) {
  const condition = sql`${channelFolderManagerSql(input.actorId, input.departmentId)}
    AND (${input.departmentId} IS NULL OR EXISTS (SELECT 1 FROM departments d WHERE d.id = ${input.departmentId}))`;
  return [
    auditLogInsert(
      db,
      {
        actorId: input.actorId,
        action: "channel_folder.create",
        targetType: "channel_folder",
        targetId: input.id,
        result: "success",
        traceId: input.traceId,
        detail: { departmentId: input.departmentId },
      },
      { onlyWhen: condition },
    ),
    db
      .insert(channelFolders)
      .select(
        sql`SELECT ${input.id}, ${input.departmentId}, ${input.name}, ${folderNameKey(input.name)},
      (SELECT ifnull(max(sort_order), 0) + 1 FROM channel_folders WHERE scope_key = ${input.departmentId ?? ""}),
      1, ${input.actorId}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE ${condition}`,
      )
      .returning(folderColumns),
  ] as const;
}

export function folderRenameStatements(db: Database, input: FolderRenameInput) {
  const condition = folderMatches(input, sql`f.version = ${input.version}`);
  return [
    assertStatement(db, input.folderId, condition),
    audit(db, input, "channel_folder.rename", condition, {}),
    db
      .update(channelFolders)
      .set({
        name: input.name,
        nameKey: folderNameKey(input.name),
        version: sql`${channelFolders.version} + 1`,
        updatedAt: new Date().toISOString(),
      })
      .where(and(eq(channelFolders.id, input.folderId), condition))
      .returning(folderColumns),
  ] as const;
}

/** detail の件数・移動元も、業務の文より前に同じ batch 内で読む。 */
function auditWithDetail(
  db: Database,
  input: FolderWriteInput,
  action: "channel_folder.delete" | "channel_folder.channel_put",
  condition: SQL,
  detail: SQL,
) {
  return auditLogInsertWithDetailSql(db, {
    actorId: input.actorId,
    action,
    targetType: "channel_folder",
    targetId: input.folderId,
    result: "success",
    traceId: input.traceId,
    // 共通部品が組む SELECT の末尾。資格がないときは、監査も0行にする。
    detail: sql`${detail} WHERE ${condition}`,
  });
}

export function folderDeleteStatements(db: Database, input: FolderWriteInput) {
  const condition = folderMatches(input);
  return [
    auditWithDetail(
      db,
      input,
      "channel_folder.delete",
      condition,
      sql`json_object('releasedCount',
      (SELECT count(*) FROM channel_folder_items WHERE folder_id = ${input.folderId}))`,
    ),
    db
      .delete(channelFolderItems)
      .where(and(eq(channelFolderItems.folderId, input.folderId), condition)),
    db
      .delete(channelFolders)
      .where(and(eq(channelFolders.id, input.folderId), condition))
      .returning({ id: channelFolders.id }),
  ] as const;
}

export function folderPutStatements(db: Database, input: FolderChannelInput) {
  const condition = folderMatches(
    input,
    sql`EXISTS (SELECT 1 FROM channels c WHERE c.room_id = ${input.channelId}
    AND c.department_id IS f.department_id AND c.deleted_at IS NULL AND c.purpose NOT IN ('case', 'announcement'))`,
  );
  return [
    auditWithDetail(
      db,
      input,
      "channel_folder.channel_put",
      condition,
      sql`json_object('channelId', ${input.channelId}, 'fromFolderId', (SELECT folder_id FROM channel_folder_items WHERE channel_id = ${input.channelId}))`,
    ),
    db
      .insert(channelFolderItems)
      .select(
        sql`SELECT ${input.channelId}, ${input.folderId}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${condition}`,
      )
      .onConflictDoUpdate({
        target: channelFolderItems.channelId,
        set: { folderId: input.folderId },
        setWhere: condition,
      })
      .returning({ channelId: channelFolderItems.channelId }),
  ] as const;
}

export function folderRemoveStatements(
  db: Database,
  input: FolderChannelInput,
) {
  const condition = sql`${folderMatches(input)} AND EXISTS (SELECT 1 FROM channel_folder_items m
    WHERE m.channel_id = ${input.channelId} AND m.folder_id = ${input.folderId})`;
  return [
    audit(db, input, "channel_folder.channel_remove", condition, {
      channelId: input.channelId,
    }),
    db
      .delete(channelFolderItems)
      .where(
        and(
          eq(channelFolderItems.channelId, input.channelId),
          eq(channelFolderItems.folderId, input.folderId),
          condition,
        ),
      )
      .returning({ channelId: channelFolderItems.channelId }),
  ] as const;
}

export function folderMoveStatements(
  db: Database,
  input: FolderMoveInput,
  folder: { departmentId: string | null; sortOrder: number },
  neighborOrder: number,
) {
  const compare =
    input.direction === "up"
      ? sql`n.sort_order < f.sort_order`
      : sql`n.sort_order > f.sort_order`;
  const order = input.direction === "up" ? sql`DESC` : sql`ASC`;
  const condition = folderMatches(
    input,
    sql`f.version = ${input.version} AND f.sort_order = ${folder.sortOrder}
    AND EXISTS (SELECT 1 FROM channel_folders n WHERE n.id = ${input.neighborId} AND n.version = ${input.neighborVersion}
      AND n.sort_order = ${neighborOrder} AND n.department_id IS f.department_id)
    AND ${input.neighborId} = (SELECT n.id FROM channel_folders n WHERE n.department_id IS f.department_id AND ${compare} ORDER BY n.sort_order ${order} LIMIT 1)`,
  );
  const stillAllowed = channelFolderManagerSql(
    input.actorId,
    folder.departmentId,
  );
  const temporaryExists = folderMatches(
    input,
    sql`f.version = ${input.version} AND f.sort_order = ${-folder.sortOrder}`,
  );
  const now = new Date().toISOString();
  return [
    assertStatement(db, input.folderId, condition),
    audit(db, input, "channel_folder.move", condition, {
      direction: input.direction,
      neighborId: input.neighborId,
    }),
    db
      .update(channelFolders)
      .set({ sortOrder: -folder.sortOrder })
      .where(and(eq(channelFolders.id, input.folderId), condition)),
    db
      .update(channelFolders)
      .set({
        sortOrder: folder.sortOrder,
        version: sql`${channelFolders.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(channelFolders.id, input.neighborId),
          stillAllowed,
          temporaryExists,
        ),
      )
      .returning(folderColumns),
    db
      .update(channelFolders)
      .set({
        sortOrder: neighborOrder,
        version: sql`${channelFolders.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(channelFolders.id, input.folderId),
          stillAllowed,
          temporaryExists,
        ),
      )
      .returning(folderColumns),
  ] as const;
}
