import { env } from "cloudflare:workers";
import { withRoleAssignments } from "../src/db/role-assignment.repository";
import { createLogger } from "../src/lib/logger/logger";
import { createAppAuthorizer } from "../src/services/authorizer";
import { cleanupChannelManageScenario } from "./channel-manage-fixtures";
import { testId } from "./role-fixtures";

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
