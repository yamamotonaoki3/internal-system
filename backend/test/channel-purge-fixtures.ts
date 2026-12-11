import { env } from "cloudflare:workers";
import { withRoleAssignments } from "../src/db/role-assignment.repository";
import { createLogger } from "../src/lib/logger/logger";
import { createAppAuthorizer } from "../src/services/authorizer";
import { insertReadyUser } from "./api-request";
import {
  cleanupChannelManageScenario,
  insertManagedChannel,
  markArchived,
} from "./channel-manage-fixtures";
import { insertDepartment, testId } from "./role-fixtures";

export async function seedPurgeViewers() {
  const departmentId = await insertDepartment("#498 閲覧者の部署");
  const otherDepartmentId = await insertDepartment("#498 別の部署");
  const member = await insertReadyUser("testuser_498_viewer", departmentId);
  const outsider = await insertReadyUser(
    "testuser_498_outsider",
    otherDepartmentId,
  );
  const inactive = await insertReadyUser("testuser_498_inactive", departmentId);
  return { departmentId, member, outsider, inactive };
}

export async function seedPurgeView(
  roomIds: Set<string>,
  input: {
    actor: string;
    visibility: "public" | "private";
    state: "archived" | "deleting" | "deleted";
    viewers?: string[];
  },
) {
  const roomId = testId("498VROOM");
  roomIds.add(roomId);
  let id = roomId;
  if (input.state === "deleted") {
    await env.DB.prepare(
      `INSERT INTO channel_purges (room_id, request_id, visibility, requested_by, requested_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        testId("498VREQ"),
        input.visibility,
        input.actor,
        "2026-12-10T00:00:00.000Z",
        "2026-12-10T00:00:01.000Z",
      )
      .run();
  } else {
    id = await insertManagedChannel(`#498 閲覧確認 ${roomId}`, {
      departmentId: null,
      visibility: input.visibility,
      members: input.viewers,
    });
    roomIds.add(id);
    await markArchived(id, input.actor);
    if (input.state === "archived") return id;
    await markPurging(id, input.actor);
  }
  for (const viewer of input.viewers ?? []) {
    await env.DB.prepare(
      "INSERT INTO channel_purge_viewers (room_id, user_id) VALUES (?, ?)",
    )
      .bind(id, viewer)
      .run();
  }
  return id;
}

export function canPurgeAs(userId: string) {
  return withRoleAssignments(env, (roles) =>
    createAppAuthorizer(roles, { logger: createLogger() }).can(
      { userId },
      "perm.deleted.purge",
      { type: "company" },
    ),
  );
}

export function holdPurgeStep<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export async function markPurging(
  roomId: string,
  actorId: string,
  leaseUntil: string | null = null,
) {
  const requestId = testId("PURG");
  await env.DB.prepare(
    `
    INSERT INTO channel_purges (room_id, request_id, visibility, requested_by, requested_at, guard_room_id, guard_archived_at, lease_until)
    SELECT room_id, ?, visibility, ?, deleted_at, room_id, deleted_at, ?
    FROM channels WHERE room_id = ?
  `,
  )
    .bind(requestId, actorId, leaseUntil, roomId)
    .run();
  return requestId;
}

export function purgeRecord(roomId: string) {
  return env.DB.prepare("SELECT * FROM channel_purges WHERE room_id = ?")
    .bind(roomId)
    .first();
}

export async function completionRecipients(roomId: string) {
  const { results } = await env.DB.prepare(
    "SELECT user_id FROM notifications WHERE kind = 'channel.purge_completed' AND target_id = ?",
  )
    .bind(roomId)
    .all<{ user_id: string }>();
  return results.map(({ user_id }) => user_id);
}

export async function cleanupPurgeScenario(roomIds: ReadonlySet<string>) {
  for (const roomId of roomIds) {
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM channel_purge_viewers WHERE room_id = ?",
      ).bind(roomId),
      env.DB.prepare("DELETE FROM channel_purges WHERE room_id = ?").bind(
        roomId,
      ),
      env.DB.prepare(
        "DELETE FROM attachment_storage_operations WHERE room_id = ?",
      ).bind(roomId),
      env.DB.prepare(
        "DELETE FROM audit_logs WHERE action = 'channel.purge' AND target_id = ?",
      ).bind(roomId),
      env.DB.prepare(
        "DELETE FROM notifications WHERE kind = 'channel.purge_completed' AND target_id = ?",
      ).bind(roomId),
    ]);
  }
  await cleanupChannelManageScenario();
}
