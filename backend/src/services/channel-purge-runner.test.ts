import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TEXT_BYTES } from "../../test/attachment-files";
import {
  attachmentRow,
  bucket,
  failingDeleteBucket,
  requestEnv,
  seedStoredAttachment,
  uploadFile,
} from "../../test/attachment-fixtures";
import {
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  completionRecipients,
  holdPurgeStep,
  markPurging,
  purgeRecord,
} from "../../test/channel-purge-fixtures";
import {
  insertDepartmentWithChannels,
  makeGlobalAdmin,
} from "../../test/department-fixtures";
import {
  insertModifyUser,
  type ModifyUser,
} from "../../test/message-modify-fixtures";
import { withChannelPurges } from "../db/channel-purge.repository";
import { createLogger } from "../lib/logger/logger";
import { attachmentCleanupJob } from "./attachment.service";
import { channelPurgeJob, runChannelPurge } from "./channel-purge-runner";

let roomId: string;
let admin: ModifyUser;
const roomIds = new Set<string>();

beforeEach(async () => {
  const department = await insertDepartmentWithChannels("#498 保存物の確認");
  admin = await insertModifyUser("testuser_498_storage", department.id, 1000);
  await makeGlobalAdmin(admin.userId);
  roomId = await insertManagedChannel("#498 添付を消す部屋", {
    departmentId: department.id,
    members: [admin.userId],
  });
  roomIds.add(roomId);
});

afterEach(async () => {
  await cleanupPurgeScenario(roomIds);
  roomIds.clear();
});

const run = (bindings = env) =>
  runChannelPurge(
    bindings,
    roomId,
    { steps: 20, timeMs: 20_000 },
    createLogger(),
  );
const archiveAndMark = async () => {
  await markArchived(roomId, admin.userId);
  await markPurging(roomId, admin.userId);
};
const operations = () =>
  env.DB.prepare(
    "SELECT storage_key, state FROM attachment_storage_operations WHERE room_id = ?",
  )
    .bind(roomId)
    .all<{ storage_key: string; state: string }>();

it("#498 2-6 AC-8（AC-2）: 段の上限で止まった実行はリースを解放し、次の実行で続きを処理する", async () => {
  const id = await seedStoredAttachment(
    { roomId, uploaderId: admin.userId },
    TEXT_BYTES,
  );
  await archiveAndMark();
  await runChannelPurge(
    env,
    roomId,
    { steps: 1, timeMs: 20_000 },
    createLogger(),
  );
  expect(await attachmentRow(id)).not.toBeNull();
  expect(await purgeRecord(roomId)).toMatchObject({
    completed_at: null,
    lease_token: null,
    lease_until: null,
  });
  expect(await completionRecipients(roomId)).toEqual([]);
  await run();
  expect(await attachmentRow(id)).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([admin.userId]);
});

it("#498 2-6 AC-8（AC-2）: 古い部屋の確定が失敗しても別の部屋を同じ Cron で完了する", async () => {
  await archiveAndMark();
  const later = await insertManagedChannel("#498 後から確定した部屋", {
    departmentId: null,
  });
  const leased = await insertManagedChannel("#498 別の実行が処理中の部屋", {
    departmentId: null,
  });
  roomIds.add(later);
  roomIds.add(leased);
  await markArchived(later, admin.userId);
  await markArchived(leased, admin.userId);
  await markPurging(later, admin.userId);
  await markPurging(leased, admin.userId, "2099-01-01T00:00:00.000Z");
  // 最後の書き込みで前提を確認できない古い部屋を先に処理させる。
  await env.DB.prepare(
    "UPDATE channel_purges SET requested_at = ?, guard_room_id = NULL, guard_archived_at = NULL WHERE room_id = ?",
  )
    .bind("2000-01-01T00:00:00.000Z", roomId)
    .run();

  const job = channelPurgeJob();
  expect(job.cron).toBe("17 18 * * *");
  await expect(job.run(env)).rejects.toMatchObject({
    errors: [
      expect.objectContaining({
        message: expect.stringContaining("finalize, database"),
      }),
    ],
  });
  expect(await purgeRecord(roomId)).toMatchObject({
    completed_at: null,
    lease_until: null,
    last_attempted_at: expect.any(String),
  });
  expect(await completionRecipients(roomId)).toEqual([]);
  expect(await completionRecipients(later)).toEqual([admin.userId]);
  expect(await purgeRecord(leased)).toMatchObject({
    completed_at: null,
    last_attempted_at: null,
  });
});

it("#498 2-6 AC-7（AC-2）: 先に既存の掃除が添付行を消しても、失敗した保存物を再開時に削除する", async () => {
  const id = await seedStoredAttachment(
    {
      roomId,
      uploaderId: admin.userId,
      originalName: "test_498_pending.txt",
      createdAt: "2020-01-01T00:00:00.000Z",
    },
    TEXT_BYTES,
  );
  const key = (await attachmentRow(id))?.storage_key;
  if (key === undefined) throw new Error("テスト用の保存物がありません");
  const beforeDelete = holdPurgeStep();
  const releaseDelete = holdPurgeStep();
  const held = new Proxy(bucket(), {
    get(target, property, receiver) {
      if (property === "delete")
        return async () => {
          beforeDelete.resolve();
          await releaseDelete.promise;
          throw new Error("[UNIT_TEST]#498 掃除の削除失敗");
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const cleanup = attachmentCleanupJob().run(requestEnv({ ATTACHMENTS: held }));
  try {
    await beforeDelete.promise;
    await archiveAndMark();
  } finally {
    releaseDelete.resolve();
    await cleanup;
  }
  expect(await attachmentRow(id)).toBeNull();
  expect((await operations()).results).toEqual([
    { storage_key: key, state: "cleanup" },
  ]);
  await expect(
    run(requestEnv({ ATTACHMENTS: failingDeleteBucket(bucket()) })),
  ).rejects.toThrow();
  expect(await completionRecipients(roomId)).toEqual([]);
  expect(await bucket().head(key)).not.toBeNull();
  await run();
  expect(await bucket().head(key)).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([admin.userId]);
});

it("#498 2-6 AC-7（AC-2）: 保存中に削除が確定した添付はアップロードと後始末の成功まで完了しない", async () => {
  const beforePut = holdPurgeStep<string>();
  const releasePut = holdPurgeStep();
  const held = new Proxy(failingDeleteBucket(bucket()), {
    get(target, property, receiver) {
      if (property === "put")
        return async (key: string, value: ArrayBuffer) => {
          beforePut.resolve(key);
          await releasePut.promise;
          return bucket().put(key, value);
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const upload = uploadFile(
    { kind: "room", roomId },
    "test_498_late.txt",
    TEXT_BYTES,
    admin.token,
    {
      envOverrides: { ATTACHMENTS: held },
    },
  );
  const key = await beforePut.promise;
  try {
    await archiveAndMark();
    await run();
    expect(await purgeRecord(roomId)).toMatchObject({ completed_at: null });
    expect((await operations()).results).toEqual([
      { storage_key: key, state: "uploading" },
    ]);
    expect(await completionRecipients(roomId)).toEqual([]);
  } finally {
    releasePut.resolve();
    expect((await upload).status).toBe(404);
  }
  expect(await bucket().head(key)).not.toBeNull();
  expect((await operations()).results).toEqual([
    { storage_key: key, state: "cleanup" },
  ]);
  await run();
  expect(await bucket().head(key)).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([admin.userId]);
});

it("#498 2-6 AC-8（AC-2）: R2 の応答が期限をまたいだら前の実行は次のリースや添付行を書き換えない", async () => {
  const id = await seedStoredAttachment(
    { roomId, uploaderId: admin.userId },
    TEXT_BYTES,
  );
  const key = (await attachmentRow(id))?.storage_key;
  if (key === undefined) throw new Error("テスト用の保存物がありません");
  await archiveAndMark();
  const deleteStarted = holdPurgeStep();
  const resumeDelete = holdPurgeStep();
  const held = new Proxy(bucket(), {
    get(target, property, receiver) {
      if (property === "delete")
        return async (keys: string[]) => {
          deleteStarted.resolve();
          await resumeDelete.promise;
          await target.delete(keys);
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const earlier = run(requestEnv({ ATTACHMENTS: held }));
  try {
    await deleteStarted.promise;
    await env.DB.prepare(
      "UPDATE channel_purges SET lease_until = ? WHERE room_id = ?",
    )
      .bind("2000-01-01T00:00:00.000Z", roomId)
      .run();
    const later = await withChannelPurges(env, (repository) =>
      repository.acquireLease(roomId, 60_000),
    );
    if (later === null) throw new Error("次のリースが取得できません");
    const before = await purgeRecord(roomId);
    resumeDelete.resolve();
    await earlier;
    expect(await purgeRecord(roomId)).toEqual(before);
    expect(await attachmentRow(id)).not.toBeNull();
    expect(await completionRecipients(roomId)).toEqual([]);
    expect(
      await withChannelPurges(env, (repository) =>
        repository.acquireLease(roomId, 60_000),
      ),
    ).toBeNull();
    await withChannelPurges(env, (repository) =>
      repository.releaseLease(roomId, later),
    );
  } finally {
    resumeDelete.resolve();
    await earlier;
  }
  await run();
  expect(await bucket().head(key)).toBeNull();
  expect(await attachmentRow(id)).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([admin.userId]);
});
