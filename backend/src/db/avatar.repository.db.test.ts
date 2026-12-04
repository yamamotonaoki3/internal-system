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
  await cleanupRoleTestData();
});

it("#141 AC-1・AC-3: 古いキーが一致するときだけ更新して同じ操作の監査を残す", async () => {
  const write = (expected: string | null, next: string | null) =>
    withAvatars(env, (repo) =>
      repo.replaceAvatarKey(
        { userId, expected, next },
        { traceId: "unit-avatar-db-141" },
      ),
    );
  expect(await write(null, FIRST)).toBe(true);
  expect(await write(null, SECOND)).toBe(false);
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
});
