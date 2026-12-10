import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEXT_BYTES } from "../../test/attachment-files";
import {
  attachmentRow,
  bucket,
  failingAttachmentInsertDb,
  failingDeleteBucket,
  insertAttachmentRow,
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
import {
  attachmentCleanupJob,
  attachmentStorageErrorDetails,
} from "./attachment.service";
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
  vi.restoreAllMocks();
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

const STORAGE_TEST_AGE = "2000-01-01T00:00:00.000Z";

function ageStorageOperations() {
  return env.DB.prepare(
    "UPDATE attachment_storage_operations SET created_at = ? WHERE room_id = ? AND state = 'uploading'",
  )
    .bind(STORAGE_TEST_AGE, roomId)
    .run();
}

function seedUploading(storageKey: string, createdAt: string) {
  return env.DB.prepare(
    "INSERT INTO attachment_storage_operations (storage_key, room_id, state, created_at) VALUES (?, ?, 'uploading', ?)",
  )
    .bind(storageKey, roomId, createdAt)
    .run();
}

it("#498 2-6 AC-7（レビュー1）: 要求が戻らない保存は期限を過ぎた後の掃除で引き継ぎ、削除を完了する", async () => {
  const key = "attachments/test_498_upload_without_response";
  await bucket().put(key, TEXT_BYTES);
  await seedUploading(
    key,
    new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString(),
  );
  await archiveAndMark();
  const warnings = vi
    .spyOn(console, "warn")
    .mockImplementation(() => undefined);
  await attachmentCleanupJob().run(env);
  await run();
  expect((await operations()).results).toEqual([
    { storage_key: key, state: "uploading" },
  ]);
  expect(await bucket().head(key)).not.toBeNull();
  expect(await completionRecipients(roomId)).toEqual([]);
  expect(
    warnings.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      body: "channel-purge：添付の保存記録が残っているため完了を保留した",
      attributes: { roomId, remaining: 1 },
    }),
  );
  expect(warnings.mock.calls.flat().join("\n")).not.toContain(key);

  await ageStorageOperations();
  await attachmentCleanupJob().run(
    requestEnv({ ATTACHMENTS: failingDeleteBucket(bucket()) }),
  );
  expect((await operations()).results).toEqual([
    { storage_key: key, state: "cleanup" },
  ]);
  expect(await completionRecipients(roomId)).toEqual([]);
  await run();
  await run();
  expect((await operations()).results).toEqual([]);
  expect(await bucket().head(key)).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([admin.userId]);
});

it("#498 2-6 AC-7（レビュー1）: 添付行が存在する期限切れの記録は実体と行を保持する", async () => {
  const id = await seedStoredAttachment(
    { roomId, uploaderId: admin.userId },
    TEXT_BYTES,
  );
  const key = (await attachmentRow(id))?.storage_key;
  if (key === undefined) throw new Error("テスト用の保存物がありません");
  await seedUploading(key, STORAGE_TEST_AGE);
  await attachmentCleanupJob().run(env);
  expect((await operations()).results).toEqual([]);
  expect(await attachmentRow(id)).not.toBeNull();
  expect(await bucket().head(key)).not.toBeNull();
});

it("#498 2-6 AC-7（レビュー1）: 掃除が保存記録を片付けた後で戻った PUT は添付として登録できない", async () => {
  const beforePut = holdPurgeStep<string>();
  const releasePut = holdPurgeStep();
  const held = new Proxy(bucket(), {
    get(target, property, receiver) {
      if (property === "put")
        return async (key: string, value: ArrayBuffer) => {
          beforePut.resolve(key);
          await releasePut.promise;
          return target.put(key, value);
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const upload = uploadFile(
    { kind: "room", roomId },
    "test_498_late_cleanup.txt",
    TEXT_BYTES,
    admin.token,
    {
      envOverrides: { ATTACHMENTS: held },
    },
  );
  const key = await beforePut.promise;
  try {
    await ageStorageOperations();
    await attachmentCleanupJob().run(env);
    expect((await operations()).results).toEqual([]);
  } finally {
    releasePut.resolve();
    expect((await upload).status).toBe(409);
  }
  expect(
    await env.DB.prepare(
      "SELECT id FROM message_attachments WHERE storage_key = ?",
    )
      .bind(key)
      .first(),
  ).toBeNull();
  expect(await bucket().head(key)).not.toBeNull();
});

function bucketRejectingDelete(error: Error) {
  return new Proxy(bucket(), {
    get(target, property, receiver) {
      if (property === "delete")
        return async () => {
          throw error;
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

it("#498 2-6 AC-7（レビュー6）: 分類の形式に合わない名前やコードをログに渡さない", () => {
  const storageKey = "attachments/test_498_error_field";
  const failure = Object.assign(new Error(storageKey), {
    name: storageKey,
    code: storageKey,
  });
  const objectCode = { code: { toString: () => "ServiceUnavailable" } };
  for (const error of [failure, objectCode, null, "D1_ERROR", 10001])
    expect(attachmentStorageErrorDetails(error)).toEqual({
      name: "UnknownError",
      code: undefined,
    });
});

it("#498 2-6 AC-8（レビュー6）: D1 の失敗は原因とログのエラーを残す", async () => {
  await archiveAndMark();
  const storageKey = "attachments/test_498_raw_d1_key";
  const body = "[UNIT_TEST]#498 ログに出さない投稿";
  const failure = Object.assign(new Error(`D1_ERROR: ${storageKey}, ${body}`), {
    code: "SQLITE_ERROR",
  });
  const db = new Proxy(env.DB, {
    get(target, property, receiver) {
      if (property === "prepare")
        return () => {
          throw failure;
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await expect(run(requestEnv({ DB: db }))).rejects.toMatchObject({
    cause: failure,
  });
  expect(
    logs.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      attributes: expect.objectContaining({
        roomId,
        classification: "database",
        error: { name: "Error", code: "SQLITE_ERROR" },
      }),
    }),
  );
  const output = logs.mock.calls.flat().join("\n");
  expect(output).not.toContain(storageKey);
  expect(output).not.toContain(body);
  expect(await completionRecipients(roomId)).toEqual([]);
});

it("#498 2-6 AC-8（レビュー6）: リースの解放に失敗したら原因の分類を部屋の ID とともに記録する", async () => {
  await archiveAndMark();
  const storageKey = "attachments/test_498_lease_error";
  const failure = Object.assign(new Error(`D1_ERROR: ${storageKey}`), {
    code: "SQLITE_ERROR",
  });
  const db = new Proxy(env.DB, {
    get(target, property, receiver) {
      if (property === "prepare")
        return (query: string) => {
          if (
            query.startsWith(
              'update "channel_purges" set "lease_until" = ?, "lease_token" = ? where',
            )
          )
            throw failure;
          return target.prepare(query);
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await runChannelPurge(
    requestEnv({ DB: db }),
    roomId,
    { steps: 1, timeMs: 20_000 },
    createLogger(),
  );
  expect(logs.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
    expect.objectContaining({
      body: "channel-purge：リースを解放できなかった",
      attributes: { roomId, error: { name: "Error", code: "SQLITE_ERROR" } },
    }),
  ]);
  expect(logs.mock.calls.flat().join("\n")).not.toContain(storageKey);
  expect(await purgeRecord(roomId)).toMatchObject({
    lease_until: expect.any(String),
    completed_at: null,
  });
});

it("#498 2-6 AC-7（レビュー1・6）: 後始末の D1 記録が失敗したら分類を記録し、期限後の掃除で削除を完了する", async () => {
  const key = "attachments/test_498_attachment_cleanup_key";
  const body = "[UNIT_TEST]#498 添付の後始末のログに出さない本文";
  const error = Object.assign(new Error(`D1_ERROR: ${key}, ${body}`), {
    code: "SQLITE_ERROR",
  });
  const db = new Proxy(failingAttachmentInsertDb(env.DB), {
    get(target, property, receiver) {
      if (property === "prepare")
        return (query: string) => {
          if (
            query.startsWith(
              'update "attachment_storage_operations" set "state" = ?',
            )
          )
            throw error;
          return target.prepare(query);
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await uploadFile(
    { kind: "room", roomId },
    "test_498_cleanup.txt",
    TEXT_BYTES,
    admin.token,
    {
      envOverrides: { DB: db },
    },
  );
  expect(response.status).toBe(500);
  expect(
    logs.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      body: "添付の後始末の記録に失敗した",
      attributes: { error: { name: "Error", code: "SQLITE_ERROR" } },
    }),
  );
  expect(logs.mock.calls.flat().join("\n")).not.toContain(key);
  expect(logs.mock.calls.flat().join("\n")).not.toContain(body);
  expect((await operations()).results).toEqual([
    { storage_key: expect.any(String), state: "uploading" },
  ]);
  const waiting = (await operations()).results[0];
  if (waiting === undefined) throw new Error("保存中の記録がありません");
  await archiveAndMark();
  await run();
  expect(await completionRecipients(roomId)).toEqual([]);
  expect(await bucket().head(waiting.storage_key)).not.toBeNull();
  await ageStorageOperations();
  await attachmentCleanupJob().run(env);
  await run();
  await run();
  expect((await operations()).results).toEqual([]);
  expect(await bucket().head(waiting.storage_key)).toBeNull();
  expect(await completionRecipients(roomId)).toEqual([admin.userId]);
});

it("#498 2-6 AC-7（レビュー6）: R2 の失敗は原因を残し、ログにはエラーの名前とコードだけを出す", async () => {
  const id = await seedStoredAttachment(
    { roomId, uploaderId: admin.userId },
    TEXT_BYTES,
  );
  const key = (await attachmentRow(id))?.storage_key;
  if (key === undefined) throw new Error("テスト用の保存物がありません");
  await archiveAndMark();
  const failure = Object.assign(new Error(`保存物 ${key} を削除できません`), {
    name: "R2Error",
    code: 10001,
  });
  const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await expect(
    run(requestEnv({ ATTACHMENTS: bucketRejectingDelete(failure) })),
  ).rejects.toMatchObject({
    cause: { cause: failure, message: "保存物の削除に失敗しました" },
  });
  expect(
    logs.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      body: "channel-purge：保存物の削除に失敗した",
      attributes: expect.objectContaining({
        error: { name: "R2Error", code: 10001 },
      }),
    }),
  );
  expect(
    logs.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      body: "channel-purge：裏の削除が途中で止まった",
      attributes: {
        roomId,
        step: "pending-attachments",
        classification: "storage",
      },
    }),
  );
  expect(logs.mock.calls.flat().join("\n")).not.toContain(key);
  expect(await bucket().head(key)).not.toBeNull();
  expect(await completionRecipients(roomId)).toEqual([]);
});

it("#498 2-6 AC-7（レビュー6）: 未投稿添付の掃除は R2 の分類を記録して保存先を保持する", async () => {
  const id = await seedStoredAttachment(
    {
      roomId,
      uploaderId: admin.userId,
      createdAt: "2020-01-01T00:00:00.000Z",
    },
    TEXT_BYTES,
  );
  const key = (await attachmentRow(id))?.storage_key;
  if (key === undefined) throw new Error("テスト用の保存物がありません");
  const error = Object.assign(new Error(`保存物 ${key} を削除できません`), {
    name: "R2Error",
    code: "ServiceUnavailable",
  });
  const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const info = vi.spyOn(console, "log").mockImplementation(() => undefined);
  await attachmentCleanupJob().run(
    requestEnv({ ATTACHMENTS: bucketRejectingDelete(error) }),
  );
  expect(
    logs.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      body: "attachment-cleanup：保存物の削除に失敗した",
      attributes: { error: { name: "R2Error", code: "ServiceUnavailable" } },
    }),
  );
  expect(logs.mock.calls.flat().join("\n")).not.toContain(key);
  expect((await operations()).results).toEqual([
    { storage_key: key, state: "cleanup" },
  ]);
  expect(
    info.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      body: "attachment-cleanup：掃除の残りを次回に持ち越す",
      attributes: { pendingRemain: false, storageRemain: true },
    }),
  );
});

it.each([100, 101])(
  "#498 2-6 AC-7（レビュー9）: 期限切れの未投稿添付が%d件のときは100件までを外し、残った時だけ記録する",
  async (count) => {
    const pending: string[] = [];
    for (let i = 0; i < count; i += 1) {
      pending.push(
        await insertAttachmentRow({
          roomId,
          uploaderId: admin.userId,
          createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString(),
        }),
      );
    }
    const last = pending.at(-1);
    if (last === undefined) throw new Error("確認用の添付がありません");
    const logs = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const job = attachmentCleanupJob();
    await job.run(env);
    const left = await env.DB.prepare(
      "SELECT id FROM message_attachments WHERE room_id = ?",
    )
      .bind(roomId)
      .all();
    expect(left.results).toEqual(count === 101 ? [{ id: last }] : []);
    const backlog = () =>
      logs.mock.calls
        .map(([line]) => JSON.parse(String(line)))
        .filter(
          ({ body }) =>
            body === "attachment-cleanup：掃除の残りを次回に持ち越す",
        );
    const expectedBacklog =
      count === 100
        ? []
        : [
            expect.objectContaining({
              attributes: { pendingRemain: true, storageRemain: false },
            }),
          ];
    expect(backlog()).toEqual(expectedBacklog);
    await job.run(env);
    expect(await attachmentRow(last)).toBeNull();
    expect(backlog()).toEqual(expectedBacklog);
  },
);

it("#498 2-6 AC-7（レビュー9）: R2 の削除待ちだけが100件を超えた時も持ち越しを記録する", async () => {
  const keys = Array.from(
    { length: 101 },
    (_, index) => `attachments/test_498_wait_${String(index).padStart(3, "0")}`,
  );
  await env.DB.prepare(
    `
    INSERT INTO attachment_storage_operations (storage_key, room_id, state, created_at)
    SELECT value, ?, 'cleanup', '2020-01-01T00:00:00.000Z' FROM json_each(?)
  `,
  )
    .bind(roomId, JSON.stringify(keys))
    .run();
  const logs = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const job = attachmentCleanupJob();
  const prepared: string[] = [];
  const db = new Proxy(env.DB, {
    get(target, property, receiver) {
      if (property === "prepare")
        return (query: string) => {
          prepared.push(query);
          return target.prepare(query);
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await job.run(requestEnv({ DB: db }));
  expect(prepared).not.toContainEqual(
    expect.stringMatching(/^select "id" from "message_attachments" where/i),
  );
  expect((await operations()).results).toEqual([
    { storage_key: keys.at(-1), state: "cleanup" },
  ]);
  expect(
    logs.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      body: "attachment-cleanup：掃除の残りを次回に持ち越す",
      attributes: { pendingRemain: false, storageRemain: true },
    }),
  );
  await job.run(env);
  expect((await operations()).results).toEqual([]);
});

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

it.each([
  "残件を読む前に段の上限に達する",
  "残件を読んでいる間に時間切れになる",
])(
  "#498 2-6 AC-8（レビュー1）: %s と完了の書き込みを次回に持ち越す",
  async (boundary) => {
    await archiveAndMark();
    const started = Date.now();
    const time = vi.spyOn(Date, "now").mockReturnValue(started);
    const attempts: string[] = [];
    const db = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare")
          return (query: string) => {
            if (
              query.startsWith(
                "SELECT COUNT(*) AS remaining FROM attachment_storage_operations",
              )
            ) {
              attempts.push(query);
              time.mockReturnValue(started + 20_000);
            }
            return target.prepare(query);
          };
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const stepBudget = boundary === "残件を読む前に段の上限に達する" ? 5 : 20;
    await runChannelPurge(
      requestEnv({ DB: db }),
      roomId,
      { steps: stepBudget, timeMs: 20_000 },
      createLogger(),
    );
    expect(attempts).toHaveLength(stepBudget === 5 ? 0 : 1);
    expect(await purgeRecord(roomId)).toMatchObject({
      completed_at: null,
      lease_until: null,
    });
    expect(await completionRecipients(roomId)).toEqual([]);
    time.mockRestore();
    await run();
    expect(await completionRecipients(roomId)).toEqual([admin.userId]);
  },
);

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
  const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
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
  expect(
    logs.mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toContainEqual(
    expect.objectContaining({
      body: "添付の保存物の削除に失敗した",
      attributes: { error: { name: "Error" } },
    }),
  );
  expect(logs.mock.calls.flat().join("\n")).not.toContain(key);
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
