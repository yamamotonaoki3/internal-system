import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  cleanupRoleTestData,
  insertDepartment,
  insertUser,
} from "../../test/role-fixtures";
import { withAvatars } from "./avatar.repository";

const FIRST = "avatars/01JTESTAVATAR0000000000001";
const SECOND = "avatars/01JTESTAVATAR0000000000002";
let userId: string;
let otherId: string;

beforeEach(async () => {
  const department = await insertDepartment("アバターの同時操作試験");
  userId = await insertUser("testuser_avatar_account", department);
  otherId = await insertUser("testuser_avatar_separate", department);
});
afterEach(async () => {
  await env.DB.exec("DROP TRIGGER IF EXISTS unit_141_block_audit");
  await env.DB.exec("DROP TRIGGER IF EXISTS unit_141_block_cleanup");
  await env.DB.prepare(
    "DELETE FROM avatar_cleanup_queue WHERE storage_key IN (?, ?)",
  )
    .bind(FIRST, SECOND)
    .run();
  await cleanupRoleTestData();
});

function queueFor(key: string) {
  return env.DB.prepare(
    "SELECT attempts, purge_failed_at FROM avatar_cleanup_queue WHERE storage_key = ?",
  )
    .bind(key)
    .first<{ attempts: number; purge_failed_at: string | null }>();
}

async function setExistingAvatar() {
  await env.DB.prepare("UPDATE users SET avatar_key = ? WHERE id = ?")
    .bind(FIRST, userId)
    .run();
}

it("#141 U-6: DB 確定の直後に中断しても、成功した削除だけが定期削除の対象になる", async () => {
  await setExistingAvatar();
  await withAvatars(env, async (repo) => {
    const remove = (expected: string) =>
      repo.replaceAvatarKey(
        { userId, expected, next: null },
        { traceId: "unit-avatar-interrupt" },
      );
    expect(await remove(SECOND)).toBe(false);
    expect(await queueFor(SECOND)).toBeNull();
    expect(await remove(FIRST)).toBe(true);
    expect(await repo.findOwnAvatarKey(userId)).toBeNull();
    expect(await queueFor(FIRST)).toEqual({
      attempts: 0,
      purge_failed_at: null,
    });
    expect(
      await repo.listCleanupTargets("9999-01-01T00:00:00.000Z", 100),
    ).toContainEqual({ storageKey: FIRST });
  });
});

it("#141 U-6: 削除予定を記録できないときは参照と監査を同時にロールバックする", async () => {
  await setExistingAvatar();
  await env.DB.exec(
    "CREATE TRIGGER unit_141_block_cleanup BEFORE INSERT ON avatar_cleanup_queue BEGIN SELECT RAISE(ABORT, 'unit test failure'); END",
  );
  await withAvatars(env, async (repo) => {
    await expect(
      repo.replaceAvatarKey(
        { userId, expected: FIRST, next: null },
        { traceId: "unit-avatar-interrupt" },
      ),
    ).rejects.toThrow();
    expect(await repo.findOwnAvatarKey(userId)).toBe(FIRST);
  });
  expect(await queueFor(FIRST)).toBeNull();
  const count = await env.DB.prepare(
    "SELECT count(*) AS total FROM audit_logs WHERE actor_id = ? AND action = 'profile.avatar_delete'",
  )
    .bind(userId)
    .first<number>("total");
  expect(count).toBe(0);
});

it("#141 AC-1・AC-3: 古いキーが一致するときだけ更新して同じ操作の監査を残す", async () => {
  await withAvatars(env, async (repo) => {
    await repo.reserveUpload(FIRST, "9999-01-01T00:00:00.000Z");
    await repo.reserveUpload(SECOND, "9999-01-01T00:00:00.000Z");
  });
  const write = (expected: string | null, next: string | null) =>
    withAvatars(env, (repo) =>
      repo.replaceAvatarKey(
        { userId, expected, next },
        { traceId: "unit-avatar-db-141" },
      ),
    );
  expect(await write(null, FIRST)).toBe(true);
  expect(await queueFor(FIRST)).toBeNull();
  expect(
    await withAvatars(env, (repo) =>
      repo.expireUnreferencedUpload(userId, FIRST),
    ),
  ).toBe(false);
  expect(await write(null, SECOND)).toBe(false);
  expect(await queueFor(SECOND)).toEqual({
    attempts: 0,
    purge_failed_at: null,
  });
  expect(await write(SECOND, null)).toBe(false);
  expect(
    await withAvatars(env, (repo) => repo.findActiveAvatarKey(userId)),
  ).toBe(FIRST);
  expect(
    await withAvatars(env, (repo) => repo.findOwnAvatarKey(otherId)),
  ).toBeNull();
  expect(
    await withAvatars(env, (repo) =>
      repo.findOwnAvatarKey("01JTESTAVATAR0000000000003"),
    ),
  ).toBeNull();
  expect(await write(FIRST, null)).toBe(true);
  expect(await write(FIRST, null)).toBe(false);
  expect(
    await withAvatars(env, (repo) => repo.findOwnAvatarKey(userId)),
  ).toBeNull();
  const { results } = await env.DB.prepare(
    "SELECT action, detail, target_type, target_id FROM audit_logs WHERE actor_id = ? AND trace_id = ? ORDER BY action",
  )
    .bind(userId, "unit-avatar-db-141")
    .all();
  expect(results).toEqual([
    {
      action: "profile.avatar_change",
      detail: null,
      target_type: "user",
      target_id: userId,
    },
    {
      action: "profile.avatar_delete",
      detail: null,
      target_type: "user",
      target_id: userId,
    },
  ]);
});

it("#141 AC-1: 監査が失敗したら画像の参照先の更新を取り消す", async () => {
  await withAvatars(env, (repo) =>
    repo.reserveUpload(FIRST, "9999-01-01T00:00:00.000Z"),
  );
  await env.DB.exec(
    "CREATE TRIGGER unit_141_block_audit BEFORE INSERT ON audit_logs WHEN NEW.action = 'profile.avatar_change' BEGIN SELECT RAISE(ABORT, 'unit test failure'); END",
  );
  await expect(
    withAvatars(env, (repo) =>
      repo.replaceAvatarKey(
        { userId, expected: null, next: FIRST },
        { traceId: "unit-avatar-db-141" },
      ),
    ),
  ).rejects.toThrow();
  expect(
    await withAvatars(env, (repo) => repo.findOwnAvatarKey(userId)),
  ).toBeNull();
  expect(await queueFor(FIRST)).toEqual({ attempts: 0, purge_failed_at: null });
});

it("#141 U-6: 保存の予約が失効すると確定できず、定期削除の対象になる", async () => {
  await withAvatars(env, async (repo) => {
    const finalize = () =>
      repo.replaceAvatarKey(
        { userId, expected: null, next: FIRST },
        { traceId: "unit-avatar-expiry" },
      );
    expect(await finalize()).toBe(false);
    await repo.reserveUpload(FIRST, "2025-01-01T00:00:00.000Z");
    expect(await finalize()).toBe(false);
    expect(await repo.findOwnAvatarKey(userId)).toBeNull();
    expect(
      await repo.listCleanupTargets("2025-01-02T00:00:00.000Z", 100),
    ).toContainEqual({ storageKey: FIRST });
  });
});

it("#141 U-6: 失敗した候補を削除予定に戻した後で、遅れて届いた変更が確定しない", async () => {
  await withAvatars(env, async (repo) => {
    await repo.reserveUpload(FIRST, "9999-01-01T00:00:00.000Z");
    expect(
      await repo.listCleanupTargets("9999-12-31T00:00:00.000Z", 100),
    ).not.toContainEqual({ storageKey: FIRST });
    expect(await repo.expireUnreferencedUpload(userId, FIRST)).toBe(true);
    expect(
      await repo.replaceAvatarKey(
        { userId, expected: null, next: FIRST },
        { traceId: "unit-avatar-delayed-write" },
      ),
    ).toBe(false);
    expect(await repo.findOwnAvatarKey(userId)).toBeNull();
    expect(await queueFor(FIRST)).toEqual({
      attempts: 0,
      purge_failed_at: null,
    });
  });
});
