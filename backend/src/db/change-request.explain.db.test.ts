import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import {
  cleanupAnnouncementChangeRequests,
  seedAnnouncementChangeRequests,
  CHANGE_REQUEST_TEST_BODY,
} from "../../test/announcement-moderation-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import { newUlid } from "../lib/ulid";
import {
  listRoomChangeRequestMarks,
  readChangeRequestsForViewer,
} from "./change-request.sql";
import { withDatabase } from "./database";
import { listEmergencyDeletions } from "./emergency-deletion.sql";

type Statement = { sql: string; params: unknown[] };

function recordStatements(statements: Statement[]): D1Database {
  return new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare")
        return (sql: string) => {
          const entry: Statement = { sql, params: [] };
          statements.push(entry);
          return new Proxy(target.prepare(sql), {
            get(statement, key) {
              if (key === "bind")
                return (...params: unknown[]) => {
                  entry.params = params;
                  return statement.bind(...params);
                };
              const value: unknown = Reflect.get(statement, key, statement);
              return typeof value === "function"
                ? value.bind(statement)
                : value;
            },
          });
        };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function planOf(statement: Statement | undefined) {
  if (statement === undefined) throw new Error("検証対象の SQL がありません");
  const steps = await env.DB.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`)
    .bind(...statement.params)
    .all<{ detail: string }>();
  return steps.results.map(({ detail }) => detail).join("\n");
}

afterEach(cleanupAnnouncementChangeRequests);

it("#481 AC-3: 印の取得は1回で、未処理の行と依頼者の判定に索引を使う", async () => {
  const { department, author, owner } = await seedAnnouncementChangeRequests();
  const roomId = department.announcementChannelId;
  const messageId = await insertMessage({
    roomId,
    senderId: author.userId,
    body: CHANGE_REQUEST_TEST_BODY,
  });
  await env.DB.prepare(
    `INSERT INTO message_change_requests
    (id, message_id, requested_by, kind, status, created_at) VALUES (?, ?, ?, 'edit', 'pending', ?)`,
  )
    .bind(newUlid(), messageId, owner.userId, "2026-12-09T00:00:00.000Z")
    .run();

  const statements: Statement[] = [];
  await withDatabase(
    { ...env, DB: recordStatements(statements) },
    async (db) => {
      expect(
        (
          await listRoomChangeRequestMarks(db, {
            roomId,
            viewerId: author.userId,
            limit: 100,
          })
        ).items,
      ).toEqual([{ messageId, kind: "edit" }]);
      expect(statements).toHaveLength(1);
      expect(await planOf(statements[0])).toContain(
        "message_change_requests_pending_unique",
      );
      const { audience } = await readChangeRequestsForViewer(db, {
        messageId,
        viewerId: owner.userId,
      });
      expect(audience).toMatchObject({ visible: true, own: true });
      expect(statements).toHaveLength(3);
      expect(await planOf(statements[1])).toContain(
        "message_change_requests_message_requester_idx",
      );
      expect(await planOf(statements[1])).toContain(
        "sqlite_autoindex_messages_1",
      );
    },
  );
});

it("#482 AC-1: 申請の印と一覧は各1文で、未処理の索引と状態・日時の索引を使う", async () => {
  const { department, author, owner } = await seedAnnouncementChangeRequests();
  const roomId = department.announcementChannelId;
  const messageId = await insertMessage({
    roomId,
    senderId: author.userId,
    body: CHANGE_REQUEST_TEST_BODY,
  });
  const requestId = newUlid();
  await env.DB.prepare(
    `INSERT INTO emergency_deletion_requests
    (id, message_id, requested_by, status, reason, created_at) VALUES (?, ?, ?, 'pending', ?, ?)`,
  )
    .bind(
      requestId,
      messageId,
      owner.userId,
      "[UNIT_TEST_482] 理由",
      "2026-12-09T00:00:00.000Z",
    )
    .run();
  try {
    const statements: Statement[] = [];
    await withDatabase(
      { ...env, DB: recordStatements(statements) },
      async (db) => {
        const marks = await listRoomChangeRequestMarks(db, {
          roomId,
          viewerId: author.userId,
          limit: 100,
        });
        expect(marks.items).toEqual([
          { messageId, kind: "emergency_deletion" },
        ]);
        const page = await listEmergencyDeletions(db, owner.userId, {
          status: "pending",
          limit: 20,
        });
        expect(page.items.map(({ id }) => id)).toEqual([requestId]);
        expect(statements).toHaveLength(2);
        expect(await planOf(statements[0])).toContain(
          "emergency_deletion_requests_pending_unique",
        );
        expect(await planOf(statements[1])).toContain(
          "emergency_deletion_requests_status_created_idx",
        );
      },
    );
  } finally {
    await env.DB.prepare("DELETE FROM emergency_deletion_requests WHERE id = ?")
      .bind(requestId)
      .run();
  }
});
