// Repository：案件の TODO（#149 の 149-A）。一覧・進捗と、追加・完了・完了の取り消し。DB へのアクセスはこの層に閉じ込める。
// 149-B：編集・削除（論理削除）。編集は画面が読んだ版を前提に入れ、ほかの人の変更と重なったら取り消す。
// 読み取り：中身（項目・進捗・担当の名前）を読む文に、その時点の閲覧の資格（閲覧者が有効な参加者）を入れる。確かめてから別の文で読まない。
// 書き込み：1操作＝1回の db.batch。先頭の前提（#196 の方式。案件が進行中・操作者が有効な参加者・対象の TODO の状態・担当者が有効な参加者）を
// cases.version を「そのままか NULL」にする UPDATE で確かめ、業務の文・記録の文にも同じ条件を付ける。
// 必須の行を書く文の直後には changes() の確認を置き、0行なら同じく NOT NULL 違反で batch 全体を取り消す（計画 6.10。先例：message-mentions.sql.ts）。
// どちらも CaseStateChangedError になり、Service が最初と同じ判定で読み直す（理由・すでにその状態・ID の順の逆転を読み分ける）。
// ID は外から渡す。同じ案件の TODO・同じ TODO の記録に、渡した ID 以上がすでにあれば書かない（ID の順＝確定の順にするため。計画 6.9(3)）。
// 記録の ID は、加えて記録の表の「全体」に、最初の ID 以上がないことを先頭の前提で確かめる（149-B 計画 6.1）。
// 時計が戻って ulidAfter が「前＋1」を返しても、別の TODO の記録と主キーで衝突させないため。
import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { cases, caseTodoEvents, caseTodos, users } from "../../db/schema";
import { decodeCursor, toPage } from "../lib/cursor";
import {
  activeCaseWith,
  assertStatement,
  CaseStateChangedError,
  guardChanges,
  K_ROOM,
  runWriteBatch,
  type CaseStatus,
} from "./case.repository";
import { caseContentReadableBy, caseRoomNotArchived } from "./case-room.sql";
import { eventIdsFreshSql } from "./case-todo-unassign.sql";
import { activeChannelMember } from "./channel-member.sql";
import { withDatabase, type Database } from "./database";
import {
  createRoleAssignmentRepository,
  type RoleAssignmentRepository,
} from "./role-assignment.repository";

export type TodoPerson = {
  userId: string;
  displayName: string;
  isActive: boolean;
};

export type TodoItem = {
  id: string;
  title: string;
  completed: boolean;
  version: number;
  /** 現在の担当。有効な人はいまの表示名、無効な人は担当した時点の名前（5-4 AC-6・C-74） */
  assignee: TodoPerson | null;
  /** 現在の担当がなく、担当した時点の人が残っているときだけ */
  previousAssignee: TodoPerson | null;
  /** 完了しているときだけ。完了した時の担当と、その時点の表示名（5-4 AC-11） */
  completedAssignee: TodoPerson | null;
};

export type TodoProgress = { done: number; total: number } | null;

export type TodoPage = {
  items: TodoItem[];
  nextCursor: string | null;
  progress: TodoProgress;
};

/** 書き込みの判定の材料（Service が判定の関数に渡す）。案件がなければ null */
export type TodoWriteFacts = {
  status: CaseStatus;
  actorIsParticipant: boolean;
  /** 対象の TODO（指定したとき・操作者が有効な参加者のときだけ。その案件のものがなければ null） */
  todo: {
    deleted: boolean;
    completed: boolean;
    version: number;
    title: string;
    assigneeId: string | null;
    /** 画面に返す形（すでに求める状態のときの応答に使う） */
    item: TodoItem;
  } | null;
  /** 担当者がその案件の有効な参加者か（指定したときだけ。指定しなければ null） */
  assigneeIsParticipant: boolean | null;
  /** 操作者が有効な参加者でなければ数えない（null） */
  progress: TodoProgress;
};

export type TodoAddInput = {
  caseId: string;
  actorId: string;
  todoId: string;
  eventId: string;
  title: string;
  assigneeId: string | null;
};

export type TodoStateInput = {
  caseId: string;
  actorId: string;
  todoId: string;
  eventId: string;
};

export type TodoEditInput = {
  caseId: string;
  actorId: string;
  todoId: string;
  /** 画面が読んだ版。いまの版と違えば書かない */
  version: number;
  /** 昇順の記録の ID。作る記録の数だけ前から使う（題名の変更 → 担当の変更の順） */
  eventIds: readonly string[];
  /** 整形の後の題名。undefined なら変えない */
  title?: string;
  /** 新しい担当（null は担当なし）。undefined なら変えない */
  assignee?: { id: string | null };
};

export type TodoUncompleteInput = TodoStateInput & {
  /** 担当者が外れていたときだけ使う記録 auto_unassign の ID。eventId より小さくする */
  autoUnassignEventId: string;
};

/** 復元（149-C）の入力。autoUnassignEventId < eventId */
export type TodoRestoreInput = TodoUncompleteInput;

export type TodoEventKind =
  | "create"
  | "title_change"
  | "assignee_change"
  | "complete"
  | "uncomplete"
  | "delete"
  | "restore"
  | "auto_unassign";

/** 履歴の1件。担当・前の担当の名前は記録した名前、操作した人はいまの表示名（計画 5.1） */
export type TodoEvent = {
  id: string;
  kind: TodoEventKind;
  createdAt: string;
  actor: TodoPerson;
  title: string | null;
  previousTitle: string | null;
  assignee: TodoPerson | null;
  previousAssignee: TodoPerson | null;
};

export type TodoEventPage = { items: TodoEvent[]; nextCursor: string | null };

export type DeletedTodoItem = TodoItem & {
  deletedAt: string;
  deletedBy: TodoPerson;
};

export type DeletedTodoPage = {
  items: DeletedTodoItem[];
  nextCursor: string | null;
};

/** 外側の案件（cases）の部屋が、アーカイブ・物理削除の最中でないこと（#151。案件の行を読む文の WHERE に加える） */
const liveRoomOfCases = () => caseRoomNotArchived(sql`${cases.channelId}`);

/** 操作者が、案件（別名 vc）の有効な参加者であること（中身の読み取りの資格） */
function visibleTo(caseId: string, viewerId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM cases vc WHERE vc.id = ${caseId}
    AND ${activeChannelMember(sql`vc.channel_id`, viewerId)}
    AND ${caseContentReadableBy(sql`vc.channel_id`)})`;
}

/** 案件（別名 k）の TODO（別名 t）で、extra を満たすものがあること */
function todoInCaseWith(todoId: string, extra: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM case_todos t WHERE t.id = ${todoId} AND t.case_id = k.id AND ${extra})`;
}

/** 案件（別名 k）の、削除されていない TODO（別名 t）で、extra を満たすものがあること */
function liveTodoWith(todoId: string, extra: SQL): SQL {
  return todoInCaseWith(todoId, sql`t.deleted_at IS NULL AND ${extra}`);
}

/**
 * 担当がいて、その人がいま案件の有効な参加者でないこと（完了の取り消し・復元で共用。定義元はここだけ）。
 * 案件の部屋は副問い合わせで引くので、外側の別名（k）に頼らない
 */
function assigneeGoneSql(caseId: string, assignee: SQL): SQL {
  const room = sql`(SELECT kr.channel_id FROM cases kr WHERE kr.id = ${caseId})`;
  return sql`(${assignee} IS NOT NULL AND NOT ${activeChannelMember(room, assignee)})`;
}

const ONE = sql`1`;
const ZERO = sql`0`;

/** 利用者のいまの表示名（記録の時点の名前を残すため） */
const displayNameOf = (userId: SQL | string) =>
  sql`(SELECT dn.display_name FROM users dn WHERE dn.id = ${userId})`;

function toProgress(row: { total: number; done: number } | undefined) {
  if (row === undefined || row.total === 0) return null;
  return { done: row.done, total: row.total };
}

/**
 * 復元（149-C 計画 5.4）の書き込みの文の列：前提 → 記録 auto_unassign → 確認 → 記録 restore → 確認 → TODO の更新 → 確認。
 * 前提：進行中・操作者が有効な参加者・TODO がその案件の削除済み・記録の ID が表の全体で新しい（最初の ID で確かめる。後の ID はそれより大きい）。
 * 未完了で、担当がいま有効な参加者でなければ（batch の時点の状態で判定）担当を NULL にし（担当した時点の人と名前は残す）、記録 auto_unassign を残す。
 * 完了済みは担当・完了の列を変えない（AC-13）。更新の後は前提（削除済み）が偽になるが、後ろの確認は前提を見ない
 */
export function buildRestoreTodoStatements(
  db: Database,
  input: TodoRestoreInput,
) {
  const condition = activeCaseWith(
    input.caseId,
    sql`${activeChannelMember(K_ROOM, input.actorId)}
      AND ${todoInCaseWith(input.todoId, sql`t.deleted_at IS NOT NULL`)}`,
  );
  const gone = (t: SQL) =>
    sql`(${t}.is_done = 0 AND ${assigneeGoneSql(input.caseId, sql`${t}.assignee_id`)})`;
  const now = new Date().toISOString();
  return [
    assertStatement(
      db,
      input.caseId,
      sql`${condition} AND ${eventIdsFreshSql(input.autoUnassignEventId)}`,
    ),
    db.insert(caseTodoEvents).select(
      sql`SELECT ${input.autoUnassignEventId}, ct.id, ct.case_id, 'auto_unassign', ${input.actorId}, NULL, NULL,
          ct.assignee_id, ct.recorded_assignee_name, NULL, NULL, ${now}
          FROM case_todos ct WHERE ct.id = ${input.todoId} AND ${condition} AND ${gone(sql`ct`)}`,
    ),
    guardChanges(
      db,
      input.caseId,
      sql`(SELECT CASE WHEN ${gone(sql`gt`)} THEN 1 ELSE 0 END FROM case_todos gt WHERE gt.id = ${input.todoId})`,
    ),
    db.insert(caseTodoEvents).select(
      sql`SELECT ${input.eventId}, ct.id, ct.case_id, 'restore', ${input.actorId}, ct.title, NULL,
          NULL, NULL, NULL, NULL, ${now}
          FROM case_todos ct WHERE ct.id = ${input.todoId} AND ${condition}`,
    ),
    guardChanges(db, input.caseId, ONE),
    db
      .update(caseTodos)
      .set({
        deletedAt: null,
        deletedBy: null,
        assigneeId: sql`CASE WHEN ${gone(sql`"case_todos"`)} THEN NULL ELSE "case_todos"."assignee_id" END`,
        version: sql`${caseTodos.version} + 1`,
        updatedAt: now,
      })
      .where(and(eq(caseTodos.id, input.todoId), condition))
      .returning({ id: caseTodos.id }),
    guardChanges(db, input.caseId, ONE),
  ] as const;
}

export function createCaseTodoRepository(db: Database) {
  const currentUser = alias(users, "au");
  const recordedUser = alias(users, "ru");
  const completedUser = alias(users, "cu");

  /** 項目の列と、担当の有効性（同じ文で読む） */
  const itemColumns = {
    id: caseTodos.id,
    title: caseTodos.title,
    isDone: caseTodos.isDone,
    version: caseTodos.version,
    deletedAt: caseTodos.deletedAt,
    assigneeId: caseTodos.assigneeId,
    // 同じ表を3回結合するので、同じ名前の列が重ならないよう、選択項目に別名を付ける
    assigneeName: sql<string | null>`${currentUser.displayName}`.as(
      "assignee_name",
    ),
    assigneeActive: sql<number | null>`${currentUser.isActive}`.as(
      "assignee_active",
    ),
    recordedAssigneeId: caseTodos.recordedAssigneeId,
    recordedAssigneeName: caseTodos.recordedAssigneeName,
    recordedActive: sql<number | null>`${recordedUser.isActive}`.as(
      "recorded_active",
    ),
    completedAssigneeId: caseTodos.completedAssigneeId,
    completedAssigneeName: caseTodos.completedAssigneeName,
    completedActive: sql<number | null>`${completedUser.isActive}`.as(
      "completed_active",
    ),
  };

  /** 項目の行 */
  const itemRows = (where: SQL | undefined) =>
    db
      .select(itemColumns)
      .from(caseTodos)
      .leftJoin(currentUser, eq(currentUser.id, caseTodos.assigneeId))
      .leftJoin(recordedUser, eq(recordedUser.id, caseTodos.recordedAssigneeId))
      .leftJoin(
        completedUser,
        eq(completedUser.id, caseTodos.completedAssigneeId),
      )
      .where(where);

  type ItemRow = Awaited<ReturnType<typeof itemRows>>[number];

  function toItem(row: ItemRow): TodoItem {
    const assignee =
      row.assigneeId === null
        ? null
        : row.assigneeActive === 1 && row.assigneeName !== null
          ? {
              userId: row.assigneeId,
              displayName: row.assigneeName,
              isActive: true,
            }
          : {
              userId: row.assigneeId,
              displayName: requiredName(row.recordedAssigneeName),
              isActive: false,
            };
    const previousAssignee =
      row.assigneeId === null && row.recordedAssigneeId !== null
        ? {
            userId: row.recordedAssigneeId,
            displayName: requiredName(row.recordedAssigneeName),
            isActive: row.recordedActive === 1,
          }
        : null;
    const completedAssignee =
      row.isDone === 1 && row.completedAssigneeId !== null
        ? {
            userId: row.completedAssigneeId,
            displayName: requiredName(row.completedAssigneeName),
            isActive: row.completedActive === 1,
          }
        : null;
    return {
      id: row.id,
      title: row.title,
      completed: row.isDone === 1,
      version: row.version,
      assignee,
      previousAssignee,
      completedAssignee,
    };
  }

  /** 削除済みを除いた進捗（資格の条件つき） */
  const progressQuery = (caseId: string, viewerId: string) =>
    db
      .select({
        total: sql<number>`COUNT(*)`,
        done: sql<number>`COALESCE(SUM(${caseTodos.isDone}), 0)`,
      })
      .from(caseTodos)
      .where(
        and(
          eq(caseTodos.caseId, caseId),
          isNull(caseTodos.deletedAt),
          visibleTo(caseId, viewerId),
        ),
      );

  /** 案件の行と、その時点の閲覧の資格（一覧・履歴・削除済みの一覧で共通） */
  const caseVisibleRow = (caseId: string, visible: SQL) =>
    db
      .select({
        visible: sql<number>`CASE WHEN ${visible} THEN 1 ELSE 0 END`,
      })
      .from(cases)
      .where(
        and(
          eq(cases.id, caseId),
          caseContentReadableBy(sql`${cases.channelId}`),
        ),
      )
      .limit(1);

  const deleter = alias(users, "du");
  /** 削除済みの項目の行（項目の行に、削除した人のいまの表示名と有効性を足したもの） */
  const deletedRows = (where: SQL | undefined) =>
    db
      .select({
        ...itemColumns,
        deletedBy: caseTodos.deletedBy,
        deletedByName: sql<string | null>`${deleter.displayName}`.as(
          "deleted_by_name",
        ),
        deletedByActive: sql<number | null>`${deleter.isActive}`.as(
          "deleted_by_active",
        ),
      })
      .from(caseTodos)
      .leftJoin(currentUser, eq(currentUser.id, caseTodos.assigneeId))
      .leftJoin(recordedUser, eq(recordedUser.id, caseTodos.recordedAssigneeId))
      .leftJoin(
        completedUser,
        eq(completedUser.id, caseTodos.completedAssigneeId),
      )
      .leftJoin(deleter, eq(deleter.id, caseTodos.deletedBy))
      .where(where);

  const eventActor = alias(users, "ea");
  const eventAssignee = alias(users, "eb");
  const eventPrevious = alias(users, "ep");
  /** 記録の行と、操作した人・担当・前の担当のいまの有効性（同じ表を3回結合するので、選択項目に別名を付ける） */
  const eventRows = (where: SQL | undefined) =>
    db
      .select({
        id: caseTodoEvents.id,
        kind: caseTodoEvents.kind,
        createdAt: caseTodoEvents.createdAt,
        actorId: caseTodoEvents.actorId,
        actorName: sql<string | null>`${eventActor.displayName}`.as(
          "actor_name",
        ),
        actorActive: sql<number | null>`${eventActor.isActive}`.as(
          "actor_active",
        ),
        title: caseTodoEvents.title,
        previousTitle: caseTodoEvents.previousTitle,
        assigneeId: caseTodoEvents.assigneeId,
        assigneeName: caseTodoEvents.assigneeName,
        assigneeActive: sql<number | null>`${eventAssignee.isActive}`.as(
          "event_assignee_active",
        ),
        previousAssigneeId: caseTodoEvents.previousAssigneeId,
        previousAssigneeName: caseTodoEvents.previousAssigneeName,
        previousActive: sql<number | null>`${eventPrevious.isActive}`.as(
          "event_previous_active",
        ),
      })
      .from(caseTodoEvents)
      .leftJoin(eventActor, eq(eventActor.id, caseTodoEvents.actorId))
      .leftJoin(eventAssignee, eq(eventAssignee.id, caseTodoEvents.assigneeId))
      .leftJoin(
        eventPrevious,
        eq(eventPrevious.id, caseTodoEvents.previousAssigneeId),
      )
      .where(where);

  type EventRow = Awaited<ReturnType<typeof eventRows>>[number];

  function toEvent(row: EventRow): TodoEvent {
    const recorded = (
      userId: string | null,
      name: string | null,
      active: number | null,
    ) =>
      userId === null
        ? null
        : {
            userId,
            displayName: requiredName(name),
            isActive: active === 1,
          };
    return {
      id: row.id,
      kind: row.kind,
      createdAt: row.createdAt,
      actor: {
        userId: row.actorId,
        displayName: requiredName(row.actorName),
        isActive: row.actorActive === 1,
      },
      title: row.title,
      previousTitle: row.previousTitle,
      assignee: recorded(row.assigneeId, row.assigneeName, row.assigneeActive),
      previousAssignee: recorded(
        row.previousAssigneeId,
        row.previousAssigneeName,
        row.previousActive,
      ),
    };
  }

  /** 最大の ID（ID の作り直しの基準） */
  async function maxIdOf(query: Promise<{ id: string | null }[]>) {
    const [row] = await query;
    return row?.id ?? null;
  }

  return {
    /** 一覧：追加した順（ID 昇順）。1つの batch で、案件と資格・項目・進捗を読む。資格がなければ中身を捨てる */
    async listTodos(input: {
      caseId: string;
      viewerId: string;
      limit: number;
      cursor: string | null;
    }): Promise<TodoPage | "not_found" | "not_visible"> {
      const visible = visibleTo(input.caseId, input.viewerId);
      const after =
        input.cursor === null
          ? undefined
          : gt(caseTodos.id, decodeCursor(input.cursor).id);
      const [caseRows, rows, progressRows] = await db.batch([
        caseVisibleRow(input.caseId, visible),
        itemRows(
          and(
            eq(caseTodos.caseId, input.caseId),
            isNull(caseTodos.deletedAt),
            visible,
            after,
          ),
        )
          .orderBy(asc(caseTodos.id))
          .limit(input.limit + 1),
        progressQuery(input.caseId, input.viewerId),
      ]);
      const [found] = caseRows;
      if (found === undefined) return "not_found";
      if (found.visible !== 1) return "not_visible";
      const page = toPage(rows, input.limit, (row) => ({
        v: row.id,
        id: row.id,
      }));
      return {
        items: page.items.map(toItem),
        nextCursor: page.nextCursor,
        progress: toProgress(progressRows[0]),
      };
    },

    /**
     * 履歴（149-C。EP-5-24）：古い順（記録の ID 昇順）。1つの batch で、案件と資格・記録を読む。
     * 記録の読み取りにも資格を入れる（先に読んだ資格に頼らない）。資格がなければ中身を捨てる。削除済みの TODO の記録も返す
     */
    async listTodoEvents(input: {
      caseId: string;
      todoId: string;
      viewerId: string;
      limit: number;
      cursor: string | null;
    }): Promise<TodoEventPage | "not_found" | "not_visible"> {
      const visible = visibleTo(input.caseId, input.viewerId);
      const after =
        input.cursor === null
          ? undefined
          : gt(caseTodoEvents.id, decodeCursor(input.cursor).id);
      const [caseRows, rows] = await db.batch([
        caseVisibleRow(input.caseId, visible),
        eventRows(
          and(
            eq(caseTodoEvents.todoId, input.todoId),
            eq(caseTodoEvents.caseId, input.caseId),
            visible,
            after,
          ),
        )
          .orderBy(asc(caseTodoEvents.id))
          .limit(input.limit + 1),
      ]);
      const [found] = caseRows;
      if (found === undefined) return "not_found";
      if (found.visible !== 1) return "not_visible";
      const page = toPage(rows, input.limit, (row) => ({
        v: row.id,
        id: row.id,
      }));
      return { items: page.items.map(toEvent), nextCursor: page.nextCursor };
    },

    /** 削除済みの一覧（149-C。EP-5-25）：追加した順（TODO の ID 昇順）。資格の扱いは一覧と同じ。進捗は返さない */
    async listDeletedTodos(input: {
      caseId: string;
      viewerId: string;
      limit: number;
      cursor: string | null;
    }): Promise<DeletedTodoPage | "not_found" | "not_visible"> {
      const visible = visibleTo(input.caseId, input.viewerId);
      const after =
        input.cursor === null
          ? undefined
          : gt(caseTodos.id, decodeCursor(input.cursor).id);
      const [caseRows, rows] = await db.batch([
        caseVisibleRow(input.caseId, visible),
        deletedRows(
          and(
            eq(caseTodos.caseId, input.caseId),
            isNotNull(caseTodos.deletedAt),
            visible,
            after,
          ),
        )
          .orderBy(asc(caseTodos.id))
          .limit(input.limit + 1),
      ]);
      const [found] = caseRows;
      if (found === undefined) return "not_found";
      if (found.visible !== 1) return "not_visible";
      const page = toPage(rows, input.limit, (row) => ({
        v: row.id,
        id: row.id,
      }));
      return {
        items: page.items.map((row) => ({
          ...toItem(row),
          deletedAt: requiredValue(row.deletedAt),
          deletedBy: {
            userId: requiredValue(row.deletedBy),
            displayName: requiredName(row.deletedByName),
            isActive: row.deletedByActive === 1,
          },
        })),
        nextCursor: page.nextCursor,
      };
    },

    /** 書き込みの判定の材料を、同じ時点（1つの batch）で読む。TODO・進捗は、操作者が有効な参加者のときだけ読む */
    async findTodoWriteFacts(input: {
      caseId: string;
      actorId: string;
      todoId?: string;
      assigneeId?: string;
    }): Promise<TodoWriteFacts | null> {
      const assigneeId = input.assigneeId;
      // 操作者と担当者の判定は同じ形の式になるため、選択項目に別名を付けて、列の名前を重ねない
      const assigneeIsParticipant = (
        assigneeId === undefined
          ? sql<number | null>`NULL`
          : sql<
              number | null
            >`CASE WHEN ${activeChannelMember(sql`"cases"."channel_id"`, assigneeId)} THEN 1 ELSE 0 END`
      ).as("assignee_is_participant");
      const visible = visibleTo(input.caseId, input.actorId);
      const [caseRows, todoRows, progressRows] = await db.batch([
        db
          .select({
            status: cases.status,
            actorIsParticipant:
              sql<number>`CASE WHEN ${activeChannelMember(sql`"cases"."channel_id"`, input.actorId)} THEN 1 ELSE 0 END`.as(
                "actor_is_participant",
              ),
            assigneeIsParticipant,
          })
          .from(cases)
          .where(and(eq(cases.id, input.caseId), liveRoomOfCases()))
          .limit(1),
        itemRows(
          and(
            input.todoId === undefined
              ? sql`0 = 1`
              : eq(caseTodos.id, input.todoId),
            eq(caseTodos.caseId, input.caseId),
            visible,
          ),
        ).limit(1),
        progressQuery(input.caseId, input.actorId),
      ]);
      const [found] = caseRows;
      if (found === undefined) return null;
      const [todo] = todoRows;
      return {
        status: found.status,
        actorIsParticipant: found.actorIsParticipant === 1,
        todo:
          todo === undefined
            ? null
            : {
                deleted: todo.deletedAt !== null,
                completed: todo.isDone === 1,
                version: todo.version,
                title: todo.title,
                assigneeId: todo.assigneeId,
                item: toItem(todo),
              },
        assigneeIsParticipant:
          found.assigneeIsParticipant === null
            ? null
            : found.assigneeIsParticipant === 1,
        progress: toProgress(progressRows[0]),
      };
    },

    /** 案件の TODO の最大の ID（削除済みを含む） */
    maxTodoId(caseId: string): Promise<string | null> {
      return maxIdOf(
        db
          .select({ id: sql<string | null>`MAX(${caseTodos.id})` })
          .from(caseTodos)
          .where(eq(caseTodos.caseId, caseId)),
      );
    },

    /** 記録の表の全体の最大の ID（記録の ID の作り直しの基準。計画 6.1） */
    maxEventIdOverall(): Promise<string | null> {
      return maxIdOf(
        db
          .select({ id: sql<string | null>`MAX(${caseTodoEvents.id})` })
          .from(caseTodoEvents),
      );
    },

    /**
     * 追加：前提 → TODO の挿入 → 確認 → 記録 create → 確認 → 項目と進捗の読み取り。
     * 前提：進行中・操作者が有効な参加者・担当者（指定したとき）が有効な参加者。崩れたら CaseStateChangedError で、何も残さない
     */
    async addTodo(
      input: TodoAddInput,
    ): Promise<{ item: TodoItem; progress: TodoProgress }> {
      const assigneeOk =
        input.assigneeId === null
          ? sql`1 = 1`
          : activeChannelMember(K_ROOM, input.assigneeId);
      const condition = activeCaseWith(
        input.caseId,
        sql`${activeChannelMember(K_ROOM, input.actorId)} AND ${assigneeOk}`,
      );
      const assigneeName =
        input.assigneeId === null
          ? sql`NULL`
          : sql`(SELECT an.display_name FROM users an WHERE an.id = ${input.assigneeId})`;
      const now = new Date().toISOString();
      const [, , , , , rows, progressRows] = await runWriteBatch(() =>
        db.batch([
          assertStatement(
            db,
            input.caseId,
            sql`${condition} AND ${eventIdsFreshSql(input.eventId)}`,
          ),
          db.insert(caseTodos).select(
            sql`SELECT ${input.todoId}, ${input.caseId}, ${input.title}, ${input.assigneeId}, ${input.assigneeId}, ${assigneeName},
                NULL, NULL, 0, 1, ${input.actorId}, ${now}, ${now}, NULL, NULL
                WHERE ${condition}
                  AND NOT EXISTS (SELECT 1 FROM case_todos ot WHERE ot.case_id = ${input.caseId} AND ot.id >= ${input.todoId})`,
          ),
          guardChanges(db, input.caseId, ONE),
          db.insert(caseTodoEvents).select(
            sql`SELECT ${input.eventId}, ct.id, ct.case_id, 'create', ${input.actorId}, ct.title, NULL,
                ct.assignee_id, ct.recorded_assignee_name, NULL, NULL, ${now}
                FROM case_todos ct WHERE ct.id = ${input.todoId} AND ct.case_id = ${input.caseId} AND ${condition}`,
          ),
          guardChanges(db, input.caseId, ONE),
          itemRows(
            and(
              eq(caseTodos.id, input.todoId),
              visibleTo(input.caseId, input.actorId),
            ),
          ).limit(1),
          progressQuery(input.caseId, input.actorId),
        ]),
      );
      const [row] = rows;
      // 案件の行がないと、前提・確認の UPDATE は0行で失敗しないため、結果の行で確かめる
      if (row === undefined) throw new CaseStateChangedError();
      return { item: toItem(row), progress: toProgress(progressRows[0]) };
    },

    /**
     * 完了：前提 → 記録 complete（完了の時点の担当と表示名）→ 確認 → TODO の更新 → 確認 → 進捗。
     * 記録を先に置くのは、状態の条件（未完了）が更新の後には偽になるため。前提：進行中・操作者が有効な参加者・TODO がその案件の未削除・未完了
     */
    async completeTodo(
      input: TodoStateInput,
    ): Promise<{ version: number; progress: TodoProgress }> {
      const condition = activeCaseWith(
        input.caseId,
        sql`${activeChannelMember(K_ROOM, input.actorId)}
          AND ${liveTodoWith(input.todoId, sql`t.is_done = 0`)}`,
      );
      const now = new Date().toISOString();
      const [, , , updated, , progressRows] = await runWriteBatch(() =>
        db.batch([
          assertStatement(
            db,
            input.caseId,
            sql`${condition} AND ${eventIdsFreshSql(input.eventId)}`,
          ),
          db.insert(caseTodoEvents).select(
            sql`SELECT ${input.eventId}, ct.id, ct.case_id, 'complete', ${input.actorId}, NULL, NULL,
                ct.assignee_id, (SELECT cn.display_name FROM users cn WHERE cn.id = ct.assignee_id), NULL, NULL, ${now}
                FROM case_todos ct WHERE ct.id = ${input.todoId} AND ${condition}
                  AND NOT EXISTS (SELECT 1 FROM case_todo_events oe WHERE oe.todo_id = ${input.todoId} AND oe.id >= ${input.eventId})`,
          ),
          guardChanges(db, input.caseId, ONE),
          db
            .update(caseTodos)
            .set({
              isDone: 1,
              completedAssigneeId: sql`"case_todos"."assignee_id"`,
              completedAssigneeName: sql`(SELECT cn.display_name FROM users cn WHERE cn.id = "case_todos"."assignee_id")`,
              version: sql`${caseTodos.version} + 1`,
              updatedAt: now,
            })
            .where(and(eq(caseTodos.id, input.todoId), condition))
            .returning({ version: caseTodos.version }),
          guardChanges(db, input.caseId, ONE),
          progressQuery(input.caseId, input.actorId),
        ]),
      );
      const [row] = updated;
      if (row === undefined) throw new CaseStateChangedError();
      return { version: row.version, progress: toProgress(progressRows[0]) };
    },

    /**
     * 完了の取り消し：前提 → 記録 auto_unassign（担当者がいま有効な参加者でないときだけ）→ 確認 → 記録 uncomplete → 確認 → TODO の更新 → 確認 → 進捗。
     * 担当者が外れていれば、現在の担当を NULL にする（担当した時点の人と名前は残す。計画 6.9(2)）。外れた担当は記録の assignee_* に入れる
     */
    async uncompleteTodo(
      input: TodoUncompleteInput,
    ): Promise<{ version: number; progress: TodoProgress }> {
      const condition = activeCaseWith(
        input.caseId,
        sql`${activeChannelMember(K_ROOM, input.actorId)}
          AND ${liveTodoWith(input.todoId, sql`t.is_done = 1`)}`,
      );
      const assigneeGone = (assignee: SQL) =>
        assigneeGoneSql(input.caseId, assignee);
      const noLaterEvent = (eventId: string) =>
        sql`NOT EXISTS (SELECT 1 FROM case_todo_events oe WHERE oe.todo_id = ${input.todoId} AND oe.id >= ${eventId})`;
      const now = new Date().toISOString();
      // 記録の ID の全体の新しさは、2つの ID の両方で確かめる（どちらを使うかは担当者の状態で決まるため）
      const fresh = sql`${eventIdsFreshSql(input.autoUnassignEventId)} AND ${eventIdsFreshSql(input.eventId)}`;
      const [, , , , , updated, , progressRows] = await runWriteBatch(() =>
        db.batch([
          assertStatement(db, input.caseId, sql`${condition} AND ${fresh}`),
          db.insert(caseTodoEvents).select(
            sql`SELECT ${input.autoUnassignEventId}, ct.id, ct.case_id, 'auto_unassign', ${input.actorId}, NULL, NULL,
                ct.assignee_id, ct.recorded_assignee_name, NULL, NULL, ${now}
                FROM case_todos ct WHERE ct.id = ${input.todoId} AND ${condition}
                  AND ${assigneeGone(sql`ct.assignee_id`)} AND ${noLaterEvent(input.autoUnassignEventId)}`,
          ),
          guardChanges(
            db,
            input.caseId,
            sql`(SELECT CASE WHEN ${assigneeGone(sql`gt.assignee_id`)} THEN 1 ELSE 0 END FROM case_todos gt WHERE gt.id = ${input.todoId})`,
          ),
          db.insert(caseTodoEvents).select(
            sql`SELECT ${input.eventId}, ct.id, ct.case_id, 'uncomplete', ${input.actorId}, NULL, NULL,
                NULL, NULL, NULL, NULL, ${now}
                FROM case_todos ct WHERE ct.id = ${input.todoId} AND ${condition} AND ${noLaterEvent(input.eventId)}`,
          ),
          guardChanges(db, input.caseId, ONE),
          db
            .update(caseTodos)
            .set({
              isDone: 0,
              assigneeId: sql`CASE WHEN ${assigneeGone(sql`"case_todos"."assignee_id"`)} THEN NULL ELSE "case_todos"."assignee_id" END`,
              completedAssigneeId: null,
              completedAssigneeName: null,
              version: sql`${caseTodos.version} + 1`,
              updatedAt: now,
            })
            .where(and(eq(caseTodos.id, input.todoId), condition))
            .returning({ version: caseTodos.version }),
          guardChanges(db, input.caseId, ONE),
          progressQuery(input.caseId, input.actorId),
        ]),
      );
      const [row] = updated;
      if (row === undefined) throw new CaseStateChangedError();
      return { version: row.version, progress: toProgress(progressRows[0]) };
    },

    /**
     * 編集（149-B 計画 6.2.3）：前提 → 記録 title_change → 確認 → 記録 assignee_change → 確認 → TODO の更新 → 確認 → 項目と進捗。
     * 記録を先に置くのは、版の条件が更新の後には偽になるため。変えない項目の記録の文は0行の条件で置き、確認の件数も0にする（文の位置を固定する）。
     * 前提：進行中・操作者が有効な参加者・TODO がその案件の未削除で版が一致・（担当を変えるとき）未完了で、新しい担当が有効な参加者
     */
    async editTodo(
      input: TodoEditInput,
    ): Promise<{ item: TodoItem; progress: TodoProgress }> {
      const titleChanges = input.title !== undefined;
      const assignee = input.assignee;
      const todoState =
        assignee === undefined
          ? sql`t.version = ${input.version}`
          : sql`t.version = ${input.version} AND t.is_done = 0`;
      const assigneeOk =
        assignee === undefined || assignee.id === null
          ? sql`1 = 1`
          : activeChannelMember(K_ROOM, assignee.id);
      const condition = activeCaseWith(
        input.caseId,
        sql`${activeChannelMember(K_ROOM, input.actorId)}
          AND ${liveTodoWith(input.todoId, todoState)} AND ${assigneeOk}`,
      );
      const titleEventId = eventIdAt(input.eventIds, 0);
      const assigneeEventId = eventIdAt(input.eventIds, titleChanges ? 1 : 0);
      const newAssigneeId = assignee?.id ?? null;
      const newAssigneeName =
        newAssigneeId === null ? sql`NULL` : displayNameOf(newAssigneeId);
      const titleWanted = titleChanges ? ONE : ZERO;
      const assigneeWanted = assignee === undefined ? ZERO : ONE;
      const now = new Date().toISOString();
      const [, , , , , updated, , rows, progressRows] = await runWriteBatch(
        () =>
          db.batch([
            assertStatement(
              db,
              input.caseId,
              sql`${condition} AND ${eventIdsFreshSql(titleEventId)}`,
            ),
            db.insert(caseTodoEvents).select(
              sql`SELECT ${titleEventId}, ct.id, ct.case_id, 'title_change', ${input.actorId}, ${input.title ?? null}, ct.title,
                  NULL, NULL, NULL, NULL, ${now}
                  FROM case_todos ct WHERE ct.id = ${input.todoId} AND ${titleWanted} = 1 AND ${condition}`,
            ),
            guardChanges(db, input.caseId, titleWanted),
            db.insert(caseTodoEvents).select(
              sql`SELECT ${assigneeEventId}, ct.id, ct.case_id, 'assignee_change', ${input.actorId}, NULL, NULL,
                  ${newAssigneeId}, ${newAssigneeName}, ct.assignee_id, ${displayNameOf(sql`ct.assignee_id`)}, ${now}
                  FROM case_todos ct WHERE ct.id = ${input.todoId} AND ${assigneeWanted} = 1 AND ${condition}`,
            ),
            guardChanges(db, input.caseId, assigneeWanted),
            db
              .update(caseTodos)
              .set({
                title: input.title,
                // 手で担当を変えたら、担当した時点の人と名前も新しい担当にする（担当なしなら残さない。決定 Q3）
                ...(assignee === undefined
                  ? {}
                  : {
                      assigneeId: newAssigneeId,
                      recordedAssigneeId: newAssigneeId,
                      recordedAssigneeName: newAssigneeName,
                    }),
                version: sql`${caseTodos.version} + 1`,
                updatedAt: now,
              })
              .where(and(eq(caseTodos.id, input.todoId), condition))
              .returning({ id: caseTodos.id }),
            guardChanges(db, input.caseId, ONE),
            itemRows(
              and(
                eq(caseTodos.id, input.todoId),
                visibleTo(input.caseId, input.actorId),
              ),
            ).limit(1),
            progressQuery(input.caseId, input.actorId),
          ]),
      );
      const [row] = rows;
      // 案件の行がないと、前提・確認の UPDATE は0行で失敗しないため、結果の行で確かめる
      if (updated.length === 0 || row === undefined)
        throw new CaseStateChangedError();
      return { item: toItem(row), progress: toProgress(progressRows[0]) };
    },

    /**
     * 削除（149-B 計画 6.2.4。論理削除）：前提 → 記録 delete（その時点の題名）→ 確認 → TODO の更新 → 確認。
     * 前提：進行中・操作者が有効な参加者・TODO がその案件の未削除。版は見ない（決定 Q2）。担当・完了の列は変えない（復元で引き継ぐ）
     */
    async deleteTodo(input: TodoStateInput): Promise<void> {
      const condition = activeCaseWith(
        input.caseId,
        sql`${activeChannelMember(K_ROOM, input.actorId)}
          AND ${liveTodoWith(input.todoId, ONE)}`,
      );
      const now = new Date().toISOString();
      const [, , , updated] = await runWriteBatch(() =>
        db.batch([
          assertStatement(
            db,
            input.caseId,
            sql`${condition} AND ${eventIdsFreshSql(input.eventId)}`,
          ),
          db.insert(caseTodoEvents).select(
            sql`SELECT ${input.eventId}, ct.id, ct.case_id, 'delete', ${input.actorId}, ct.title, NULL,
                NULL, NULL, NULL, NULL, ${now}
                FROM case_todos ct WHERE ct.id = ${input.todoId} AND ${condition}`,
          ),
          guardChanges(db, input.caseId, ONE),
          db
            .update(caseTodos)
            .set({
              deletedAt: now,
              deletedBy: input.actorId,
              version: sql`${caseTodos.version} + 1`,
              updatedAt: now,
            })
            .where(and(eq(caseTodos.id, input.todoId), condition))
            .returning({ id: caseTodos.id }),
          guardChanges(db, input.caseId, ONE),
        ]),
      );
      if (updated.length === 0) throw new CaseStateChangedError();
    },

    /**
     * 復元（149-C。文の順は buildRestoreTodoStatements）。後ろで項目と進捗を読む。
     * 前提が崩れたら CaseStateChangedError で、何も残さない
     */
    async restoreTodo(
      input: TodoRestoreInput,
    ): Promise<{ item: TodoItem; progress: TodoProgress }> {
      const [, , , , , updated, , rows, progressRows] = await runWriteBatch(
        () =>
          db.batch([
            ...buildRestoreTodoStatements(db, input),
            itemRows(
              and(
                eq(caseTodos.id, input.todoId),
                visibleTo(input.caseId, input.actorId),
              ),
            ).limit(1),
            progressQuery(input.caseId, input.actorId),
          ]),
      );
      const [row] = rows;
      // 案件の行がないと、前提・確認の UPDATE は0行で失敗しないため、結果の行で確かめる
      if (updated.length === 0 || row === undefined)
        throw new CaseStateChangedError();
      return { item: toItem(row), progress: toProgress(progressRows[0]) };
    },
  };
}

/** 条件で NULL でないと決まっている列。ないのは表の不変条件が崩れたとき */
function requiredValue(value: string | null): string {
  if (value === null) throw new Error("TODO の削除の記録がありません");
  return value;
}

/** 記録の ID の列から index 番目を取る。足りないのは呼び出し側の誤り */
function eventIdAt(ids: readonly string[], index: number): string {
  const id = ids[index];
  if (id === undefined) throw new Error("記録の ID が足りません");
  return id;
}

/** 担当の名前の列は、CHECK で ID と対になっている。ないのは表の不変条件が崩れたとき */
function requiredName(name: string | null): string {
  if (name === null) throw new Error("TODO の担当の名前がありません");
  return name;
}

export type CaseTodoRepository = ReturnType<typeof createCaseTodoRepository>;

export function withCaseTodos<T>(
  env: Env,
  run: (
    repository: CaseTodoRepository,
    roles: RoleAssignmentRepository,
  ) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) =>
    run(createCaseTodoRepository(db), createRoleAssignmentRepository(db)),
  );
}
