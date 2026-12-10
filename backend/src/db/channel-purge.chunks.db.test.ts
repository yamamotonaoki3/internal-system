import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  insertManagedChannel,
  managedChannelRow,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  completionRecipients,
  markPurging,
  purgeRecord,
} from "../../test/channel-purge-fixtures";
import { makeGlobalAdmin } from "../../test/department-fixtures";
import { insertMessage, messageIds } from "../../test/message-fixtures";
import { insertDepartment, insertUser, testId } from "../../test/role-fixtures";
import { withChannelPurges } from "./channel-purge.repository";

let actorId: string;
let roomId: string;
const rooms = new Set<string>();
const acquire = () =>
  withChannelPurges(env, (repository) =>
    repository.acquireLease(roomId, 60_000),
  );
const finalize = (token: string) =>
  withChannelPurges(env, (repository) => repository.finalize(roomId, token));

beforeEach(async () => {
  const departmentId = await insertDepartment("[UNIT_TEST]#498 塊の削除の部署");
  actorId = await insertUser("testuser_498_chunks", departmentId);
  await makeGlobalAdmin(actorId);
  roomId = await insertManagedChannel("#498 塊の削除", {
    departmentId: null,
    members: [actorId],
  });
  rooms.add(roomId);
  await markArchived(roomId, actorId);
  await markPurging(roomId, actorId);
});

afterEach(async () => {
  await cleanupPurgeScenario(rooms);
  rooms.clear();
});

it("#498 2-6 AC-8（AC-2）: 最後の前提が崩れたら参加・アーカイブ記録・通知・完了時刻は変わらない", async () => {
  const token = await acquire();
  if (token === null) throw new Error("テストのリースが取得できません");
  // 古い復元と同時だった場合に相当する、不整合な削除記録をテスト用の DB に作る。
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE channel_purges SET guard_room_id = NULL, guard_archived_at = NULL WHERE room_id = ?",
    ).bind(roomId),
    env.DB.prepare(
      "UPDATE channels SET deleted_at = NULL WHERE room_id = ?",
    ).bind(roomId),
  ]);
  await expect(finalize(token)).rejects.toThrow();
  expect(
    await env.DB.prepare(
      "SELECT user_id FROM channel_members WHERE channel_id = ?",
    )
      .bind(roomId)
      .first(),
  ).toEqual({ user_id: actorId });
  expect(
    await env.DB.prepare(
      "SELECT channel_id FROM channel_archive_events WHERE channel_id = ?",
    )
      .bind(roomId)
      .first(),
  ).toEqual({ channel_id: roomId });
  expect(await purgeRecord(roomId)).toMatchObject({ completed_at: null });
  expect(await completionRecipients(roomId)).toEqual([]);
});

it("#498 2-6 AC-8（AC-2）: 期限切れの実行は新しいリースを解放できず、塊も完了も書けない", async () => {
  const id = await insertMessage({
    roomId,
    senderId: actorId,
    id: testId("MESSAGE"),
    body: "[UNIT_TEST]#498 リースの確認",
  });
  const earlier = await acquire();
  if (earlier === null) throw new Error("最初のリースが取得できません");
  expect(await acquire()).toBeNull();
  await env.DB.prepare(
    "UPDATE channel_purges SET lease_until = '2000-01-01T00:00:00.000Z' WHERE room_id = ?",
  )
    .bind(roomId)
    .run();
  const later = await acquire();
  if (later === null) throw new Error("次のリースが取得できません");
  expect(later).not.toBe(earlier);
  await withChannelPurges(env, (repository) =>
    repository.releaseLease(roomId, earlier),
  );
  expect(await acquire()).toBeNull();
  expect(
    await withChannelPurges(env, (repository) =>
      repository.deleteMessageChunk(roomId, earlier, [id], []),
    ),
  ).toBe(false);
  expect(await finalize(earlier)).toBe(false);
  expect(await messageIds(roomId)).toEqual([id]);
  expect(await completionRecipients(roomId)).toEqual([]);
  expect(
    await withChannelPurges(env, (repository) =>
      repository.deleteMessageChunk(roomId, later, [id], []),
    ),
  ).toBe(true);
  expect(await finalize(later)).toBe(true);
  expect(await finalize(later)).toBe(false);
  expect(await acquire()).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([actorId]);
});

it("#498 2-6 AC-8（AC-2）: 削除を完了した後にだけ同じ名前を再利用できる", async () => {
  const createWithSameName = () =>
    insertManagedChannel("#498 塊の削除", { departmentId: null });
  await expect(createWithSameName()).rejects.toThrow(
    "UNIQUE constraint failed",
  );
  const token = await acquire();
  if (token === null) throw new Error("テストのリースを取得できません");
  expect(await finalize(token)).toBe(true);
  const replacement = await createWithSameName();
  rooms.add(replacement);
  expect(await managedChannelRow(replacement)).toMatchObject({
    name: "[UNIT_TEST]#498 塊の削除",
    deleted_at: null,
  });
  expect(await managedChannelRow(roomId)).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([actorId]);
});
