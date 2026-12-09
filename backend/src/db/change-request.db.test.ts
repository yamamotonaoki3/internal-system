import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHANGE_REQUEST_TEST_BODY,
  CHANGE_REQUEST_TEST_REASON,
  cleanupAnnouncementChangeRequests,
  seedAnnouncementChangeRequests,
} from "../../test/announcement-moderation-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  archiveChannel,
  deactivateDepartment,
  leaveChannel,
  markDeleted,
  messageRow,
  modifyTraceId,
} from "../../test/message-modify-fixtures";
import { makeOwner } from "../../test/department-fixtures";
import { deactivateUser } from "../../test/dm-fixtures";
import { decodeCursor } from "../lib/cursor";
import { newUlid } from "../lib/ulid";
import {
  auditLogInsert,
  auditLogInsertWithDetailSql,
} from "./audit-log.repository";
import {
  ChangeRequestDuplicateError,
  ChangeRequestPreconditionError,
  createChangeRequestRepository,
} from "./change-request.repository";
import {
  listRoomChangeRequestMarks,
  readChangeRequestsForViewer,
} from "./change-request.sql";
import { withDatabase, type Database } from "./database";
import {
  deleteByGlobalAdmin,
  deleteIfModifiable,
  updateBodyIfModifiable,
} from "./message-modify.sql";
import { withMessages } from "./message.repository";

const now = "2026-12-09T00:00:00.000Z";
const editedBody = "[UNIT_TEST_481]修正後のお知らせ";
let world: Awaited<ReturnType<typeof seedAnnouncementChangeRequests>>;
let messageId: string;
const roomId = () => world.department.announcementChannelId;

beforeEach(async () => {
  world = await seedAnnouncementChangeRequests();
  messageId = await insertMessage({
    roomId: roomId(),
    senderId: world.author.userId,
    body: CHANGE_REQUEST_TEST_BODY,
  });
});
afterEach(cleanupAnnouncementChangeRequests);

function insertRequest(
  input: {
    id?: string;
    postId?: string;
    by?: string;
    kind?: string;
    reason?: string | null;
    status?: string;
    resolvedAt?: string;
    closedAt?: string;
  } = {},
) {
  return env.DB.prepare(
    `INSERT INTO message_change_requests (id, message_id, requested_by, kind, reason, status, created_at, resolved_at, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      input.id ?? newUlid(),
      input.postId ?? messageId,
      input.by ?? world.owner.userId,
      input.kind ?? "edit",
      input.reason ?? null,
      input.status ?? "pending",
      now,
      input.resolvedAt ?? null,
      input.closedAt ?? null,
    )
    .run();
}

describe("#481 依頼の制約と対応済みの監査", () => {
  it.each([
    ["種類", { kind: "other" }],
    ["状態", { status: "other" }],
    ["空の理由", { reason: "" }],
    ["501文字の理由", { reason: "あ".repeat(501) }],
    ["対応済み日時がない", { status: "resolved" }],
    ["無効化日時がない", { status: "void" }],
    [
      "対応済みに両方の日時がある",
      { status: "resolved", resolvedAt: now, closedAt: now },
    ],
    [
      "無効に両方の日時がある",
      { status: "void", resolvedAt: now, closedAt: now },
    ],
    ["未処理に対応済み日時がある", { resolvedAt: now }],
    ["未処理に無効化日時がある", { closedAt: now }],
  ] as const)("#481 7-2 AC-6: 制約で拒否する（%s）", async (_label, input) => {
    await expect(insertRequest(input)).rejects.toThrow(
      /CHECK constraint failed/i,
    );
  });

  it("#481 7-2 AC-6: 未処理だけ投稿と種類の組を一意にする", async () => {
    await insertRequest({ status: "resolved", resolvedAt: now, reason: "あ" });
    await insertRequest({ reason: "あ".repeat(500) });
    await expect(insertRequest()).rejects.toThrow(/UNIQUE constraint failed/i);
    await expect(insertRequest({ kind: "delete" })).resolves.toMatchObject({
      success: true,
    });
  });

  it.each(
    [false, true].flatMap((withRoom) =>
      [0, 1, 2].map((count) => ({ withRoom, count })),
    ),
  )(
    "#481 AC-2: 編集は部屋引数=$withRoom・未処理$count 件でも本文を更新し同じ形で監査する",
    async ({ withRoom, count }) => {
      const ids = [];
      for (const kind of ["edit", "delete"].slice(0, count)) {
        const id = newUlid();
        await insertRequest({ id, kind, reason: CHANGE_REQUEST_TEST_REASON });
        ids.push(id);
      }
      await insertRequest({
        status: "resolved",
        resolvedAt: "2026-12-08T00:00:00.000Z",
      });
      const traceId = modifyTraceId();
      const changed = await withMessages(env, (repository) =>
        repository.updateBodyIfModifiable({
          messageId,
          userId: world.author.userId,
          body: editedBody,
          editedAt: now,
          ...(withRoom ? { roomId: roomId() } : {}),
          ...{ traceId },
        }),
      );
      expect(changed).toBe(1);
      expect(await messageRow(messageId)).toMatchObject({
        body: editedBody,
        edited_at: now,
      });
      const resolved = await env.DB.prepare(
        `SELECT id, closed_at FROM message_change_requests WHERE message_id = ? AND status = 'resolved' AND resolved_at = ? ORDER BY id`,
      )
        .bind(messageId, now)
        .all();
      const sortedIds = ids.sort();
      expect(resolved.results).toEqual(
        sortedIds.map((id) => ({ id, closed_at: null })),
      );
      const audits = await env.DB.prepare(
        `SELECT trace_id, target_type, detail FROM audit_logs WHERE action = 'message.edit' AND target_id = ?`,
      )
        .bind(messageId)
        .all<{ trace_id: string; target_type: string; detail: string }>();
      expect(
        audits.results.map((audit) => ({
          ...audit,
          detail: JSON.parse(audit.detail),
        })),
      ).toEqual(
        count === 0
          ? []
          : [
              {
                trace_id: traceId,
                target_type: "message",
                detail: {
                  roomId: roomId(),
                  resolvedRequestIds: sortedIds.join(","),
                },
              },
            ],
      );
    },
  );
});

const readDetails = (viewerId: string, id = messageId) =>
  withDatabase(env, (db) =>
    readChangeRequestsForViewer(db, { viewerId, messageId: id }),
  );

const readMarks = (viewerId: string) =>
  withDatabase(env, (db) =>
    listRoomChangeRequestMarks(db, { viewerId, roomId: roomId(), limit: 100 }),
  );

const creationInput = () => ({
  id: newUlid(),
  messageId,
  roomId: roomId(),
  userId: world.owner.userId,
  kind: "edit" as const,
  reason: CHANGE_REQUEST_TEST_REASON,
  createdAt: now,
  traceId: modifyTraceId(),
});

const create = () =>
  withDatabase(env, (db) =>
    createChangeRequestRepository(db).create(creationInput()),
  );

function withBatchStub<T>(
  batch: () => Promise<unknown>,
  run: (db: Database) => Promise<T>,
) {
  return withDatabase(env, (db) =>
    run(
      new Proxy(db, {
        get(target, property, receiver) {
          if (property === "batch") return batch;
          return Reflect.get(target, property, receiver);
        },
      }),
    ),
  );
}

function createWithFailure(error: unknown) {
  return withBatchStub(
    () => Promise.reject(error),
    (db) => createChangeRequestRepository(db).create(creationInput()),
  );
}

describe("#481 AC-2 投稿を更新した文の結果", () => {
  function editInput() {
    return {
      messageId,
      userId: world.author.userId,
      traceId: modifyTraceId(),
      body: editedBody,
      editedAt: now,
    };
  }

  it.each([false, true])(
    "#481 7-2 AC-6: 部屋の指定=%s で更新の結果が欠けていれば編集を成功にしない",
    async (withRoom) => {
      await expect(
        withBatchStub(
          () => Promise.resolve([]),
          (db) =>
            updateBodyIfModifiable(db, {
              ...editInput(),
              ...(withRoom ? { roomId: roomId() } : {}),
            }),
        ),
      ).rejects.toThrow("メッセージの編集の結果を読めませんでした");
    },
  );

  it("#481 7-2 AC-6: 部屋の指定がない編集は予期しない制約エラーを元のまま返す", async () => {
    const failure = new Error("NOT NULL constraint failed: messages.body");
    await expect(
      withBatchStub(
        () => Promise.reject(failure),
        (db) => updateBodyIfModifiable(db, editInput()),
      ),
    ).rejects.toBe(failure);
  });

  it("#481 7-2 AC-6: 削除した文の結果が欠けた場合は本人・全体管理者ともに失敗する", async () => {
    const input = {
      messageId,
      userId: world.author.userId,
      roomId: roomId(),
      traceId: modifyTraceId(),
      deletedAt: now,
    };
    const noResults = () => Promise.resolve([]);
    await expect(
      withBatchStub(noResults, (db) => deleteIfModifiable(db, input)),
    ).rejects.toThrow("メッセージの削除の結果を読めませんでした");
    await expect(
      withBatchStub(noResults, (db) =>
        deleteByGlobalAdmin(db, {
          ...input,
          userId: world.admin.userId,
          reason: CHANGE_REQUEST_TEST_REASON,
        }),
      ),
    ).rejects.toThrow("お知らせの投稿の削除の結果を読めませんでした");
  });
});

it("#481 7-2 AC-6: 監査は条件に従い既存の明細とSQLで組む明細を保存する", async () => {
  const row = {
    actorId: world.author.userId,
    action: "message.edit",
    targetType: "message",
    targetId: messageId,
    result: "success",
    traceId: modifyTraceId(),
  } as const;
  await withDatabase(env, async (db) => {
    await db.batch([
      auditLogInsert(db, { ...row, detail: { phase: 1 } }),
      auditLogInsert(
        db,
        { ...row, detail: { phase: 2 } },
        { onlyWhen: sql`0` },
      ),
      auditLogInsert(
        db,
        { ...row, detail: { phase: 3 } },
        { onlyWhen: sql`1` },
      ),
      auditLogInsertWithDetailSql(db, {
        ...row,
        detail: sql`json_object('phase', 4)`,
      }),
      auditLogInsert(db, row, {
        onlyWhen: sql`0`,
        detailSql: sql`json_object('phase', 5)`,
      }),
      auditLogInsert(db, row, {
        onlyWhen: sql`1`,
        detailSql: sql`json_object('phase', 6)`,
      }),
    ]);
  });
  const result = await env.DB.prepare(
    "SELECT detail FROM audit_logs WHERE trace_id = ? ORDER BY detail",
  )
    .bind(row.traceId)
    .all<{ detail: string }>();
  expect(result.results.map(({ detail }) => JSON.parse(detail))).toEqual([
    { phase: 1 },
    { phase: 3 },
    { phase: 4 },
    { phase: 6 },
  ]);
});

async function removeOwner() {
  await env.DB.prepare(
    "DELETE FROM user_role_assignments WHERE user_id = ? AND scope_type = 'department'",
  )
    .bind(world.owner.userId)
    .run();
}

async function effects() {
  return env.DB.prepare(
    `SELECT
    (SELECT COUNT(*) FROM message_change_requests WHERE message_id = ?1) AS requests,
    (SELECT COUNT(*) FROM notifications WHERE message_id = ?1) AS notifications,
    (SELECT COUNT(*) FROM audit_logs WHERE target_id = ?1) AS audits`,
  )
    .bind(messageId)
    .first();
}

describe("#481 AC-3 書き込み時と読み取り時の資格", () => {
  it("#481 7-2 AC-6: 詳細を読む時点で投稿が存在しなければ資格と依頼を返さない", async () => {
    expect(await readDetails(world.admin.userId, newUlid())).toEqual({
      audience: null,
      items: [],
    });
  });

  it.each(["author", "owner", "admin", "reader"] as const)(
    "#481 AC-3: 無効な利用者 %s に詳細も印も返さない",
    async (viewer) => {
      await insertRequest({ by: world.owner.userId });
      await insertRequest({ kind: "delete", by: world.reader.userId });
      const { userId } = world[viewer];
      await deactivateUser(userId);
      const details = await readDetails(userId);
      expect(details.audience?.visible).toBe(false);
      expect(details.items).toEqual([]);
      expect(await readMarks(userId)).toEqual({ items: [], nextCursor: null });
    },
  );

  it("#481 AC-3: オーナー交代後、前任者は本人の依頼だけを読める", async () => {
    await insertRequest();
    await insertRequest({ kind: "delete", by: world.admin.userId });
    await removeOwner();
    await makeOwner(world.reader.userId, world.department.id);
    expect(
      (await readDetails(world.owner.userId)).items.map(({ kind }) => kind),
    ).toEqual(["edit"]);
    expect((await readMarks(world.owner.userId)).items).toEqual([
      { messageId, kind: "edit" },
    ]);
    expect(
      (await readDetails(world.reader.userId)).items
        .map(({ kind }) => kind)
        .sort(),
    ).toEqual(["delete", "edit"]);
  });

  it("#481 AC-3: 別の投稿の本人であっても同じ部屋の依頼をまとめて読めない", async () => {
    const other = await insertMessage({
      roomId: roomId(),
      senderId: world.reader.userId,
      body: CHANGE_REQUEST_TEST_BODY,
    });
    await insertRequest({ postId: other });
    await insertRequest();
    expect((await readMarks(world.author.userId)).items).toEqual([
      { messageId, kind: "edit" },
    ]);
    expect(await readDetails(world.author.userId, other)).toMatchObject({
      audience: { visible: true, full: false, own: false },
      items: [],
    });
    await archiveChannel(roomId());
    expect(await readDetails(world.admin.userId)).toMatchObject({
      audience: { visible: false },
      items: [],
    });
    expect(await readMarks(world.admin.userId)).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("#481 7-2 AC-6: 101件の印を種類と投稿IDで分け、依頼のIDをカーソルに含めない", async () => {
    await insertRequest();
    await insertRequest({ kind: "delete" });
    const ids = [messageId];
    for (let i = 0; i < 99; i += 1) {
      const postId = await insertMessage({
        roomId: roomId(),
        senderId: world.author.userId,
        body: CHANGE_REQUEST_TEST_BODY,
      });
      await insertRequest({ postId });
      ids.push(postId);
    }
    const { items, nextCursor } = await readMarks(world.admin.userId);
    expect(items).toEqual(
      ids
        .sort()
        .reverse()
        .map((messageId) => ({ messageId, kind: "edit" })),
    );
    if (nextCursor === null) throw new Error("印に続きがありません");
    const cursor = decodeCursor(nextCursor);
    expect(cursor).toEqual({ v: "edit", id: items.at(-1)?.messageId });
    expect(
      await withDatabase(env, (db) =>
        listRoomChangeRequestMarks(db, {
          viewerId: world.admin.userId,
          roomId: roomId(),
          limit: 100,
          cursor,
        }),
      ),
    ).toEqual({ items: [{ messageId, kind: "delete" }], nextCursor: null });
  });

  it.each([
    ["ロールを外す", removeOwner],
    ["投稿を削除する", () => markDeleted(messageId, world.author.userId)],
    ["部署を無効にする", () => deactivateDepartment(world.department.id)],
    ["部屋をアーカイブする", () => archiveChannel(roomId())],
  ] as const)(
    "#481 7-2 AC-6: 依頼作成直前に%sと三つの書き込みを取り消す",
    async (_label, interrupt) => {
      await interrupt();
      await expect(create()).rejects.toBeInstanceOf(
        ChangeRequestPreconditionError,
      );
      expect(await effects()).toEqual({
        requests: 0,
        notifications: 0,
        audits: 0,
      });
    },
  );

  it.each([
    ["notifications", "kind", "message_change.edit_requested"],
    ["audit_logs", "action", "message_change_request.edit_requested"],
  ] as const)(
    "#481 7-2 AC-6: %s の書き込みが失敗すると依頼を取り消す",
    async (table, column, value) => {
      await env.DB.prepare(
        `CREATE TRIGGER unit_481_write_failure BEFORE INSERT ON ${table}
      WHEN NEW.${column} = '${value}' BEGIN SELECT RAISE(ABORT, 'unit_481_write_failure'); END`,
      ).run();
      try {
        await expect(create()).rejects.toHaveProperty("cause");
        expect(await effects()).toEqual({
          requests: 0,
          notifications: 0,
          audits: 0,
        });
      } finally {
        await env.DB.prepare("DROP TRIGGER unit_481_write_failure").run();
      }
    },
  );

  it("#481 AC-2: 拒否された本人の編集と削除は依頼と監査を変えない", async () => {
    await insertRequest();
    await leaveChannel(roomId(), world.author.userId);
    const input = {
      messageId,
      userId: world.author.userId,
      roomId: roomId(),
      traceId: modifyTraceId(),
    };
    await withMessages(env, async (repository) => {
      expect(
        await repository.updateBodyIfModifiable({
          ...input,
          body: editedBody,
          editedAt: now,
        }),
      ).toBe(0);
      expect(
        await repository.deleteIfModifiable({ ...input, deletedAt: now }),
      ).toBe(0);
    });
    expect((await readDetails(world.author.userId)).items).toHaveLength(1);
    expect(await effects()).toEqual({
      requests: 1,
      notifications: 0,
      audits: 0,
    });
  });
});

describe("#481 依頼の前提と重複を区別するD1エラー", () => {
  const missing =
    "NOT NULL constraint failed: message_change_requests.message_id";
  const duplicate =
    "UNIQUE constraint failed: message_change_requests.message_id, message_change_requests.kind";

  it.each([
    [
      missing,
      ChangeRequestPreconditionError,
      "依頼を作成する前提が変わりました",
    ],
    [
      `D1_ERROR: ${missing}: SQLITE_CONSTRAINT`,
      ChangeRequestPreconditionError,
      "依頼を作成する前提が変わりました",
    ],
    [
      duplicate,
      ChangeRequestDuplicateError,
      "同じ種類の未処理の依頼があります",
    ],
    [
      `D1_ERROR: ${duplicate}: SQLITE_CONSTRAINT`,
      ChangeRequestDuplicateError,
      "同じ種類の未処理の依頼があります",
    ],
  ] as const)(
    "#481 7-2 AC-6: D1の専用エラーを識別し、原因を保つ（%s）",
    async (message, type, expected) => {
      const failure = new Error("[UNIT_TEST_481] バッチの失敗", {
        cause: new Error(message),
      });
      const result = createWithFailure(failure);
      await expect(result).rejects.toBeInstanceOf(type);
      await expect(result).rejects.toMatchObject({
        message: expected,
        cause: failure,
      });
    },
  );

  it("#481 7-2 AC-6: 別の制約の失敗や未知の失敗を元の値のまま上げる", async () => {
    const tooDeep = Array.from({ length: 5 }).reduce<Error>(
      (cause) => new Error("[UNIT_TEST_481] バッチの失敗", { cause }),
      new Error(missing),
    );
    for (const failure of [
      new Error(`[UNIT_TEST_481] ${missing}`),
      new Error(`${missing}_other`),
      new Error(`[UNIT_TEST_481] ${duplicate}`),
      new Error(`${duplicate}_other`),
      new Error(
        "NOT NULL constraint failed: message_change_requests.requested_by",
      ),
      new Error("UNIQUE constraint failed: message_change_requests.id"),
      "[UNIT_TEST_481] 原因がエラー以外の値",
      tooDeep,
    ]) {
      await expect(createWithFailure(failure)).rejects.toBe(failure);
    }
  });
});
