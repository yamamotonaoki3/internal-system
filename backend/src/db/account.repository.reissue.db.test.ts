import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  authAuditRows,
  cleanupAuthTestData,
  insertSession,
  sessionRow,
  setUserPassword,
  TEST_PASSWORD_HASH,
} from "../../test/auth-fixtures";
import {
  cleanupDepartmentTestData,
  insertDepartmentWithChannels,
  makeGlobalAdmin,
} from "../../test/department-fixtures";
import { insertUser } from "../../test/role-fixtures";
import {
  AccountStateChangedError,
  withAccounts,
  type AccountReissueInput,
} from "./account.repository";
import { withAuth } from "./auth.repository";

const now = new Date("2026-12-08T01:00:00.000Z");
const createdAt = "2026-12-08T00:45:00.000Z";
const revokedAt = "2026-12-08T00:55:00.000Z";
const passwordHash = "unit-127-updated-hash";
const traceId = "unit-auth-127-reissue";
const loginId = "testuser_127_db_target";
const displayName = "[UNIT_TEST]127 対象";
let target: string;
let actor: string;
let member: string;
let actorSessionId: string;
let otherSessionId: string;
let targetSessionIds: string[];

async function reissue(overrides: Partial<AccountReissueInput> = {}) {
  return withAccounts(env, (repository) =>
    repository.reissuePassword({
      targetId: target,
      actorId: actor,
      actorSessionId,
      passwordHash,
      expectedCredentialStamp: TEST_PASSWORD_HASH,
      expectedDisplayName: displayName,
      now,
      traceId,
      ...overrides,
    }),
  );
}

const userState = () =>
  env.DB.prepare(
    "SELECT password_hash, must_change_password FROM users WHERE id = ?",
  )
    .bind(target)
    .first<{ password_hash: string; must_change_password: number }>();

async function snapshot() {
  return {
    user: await userState(),
    sessions: await Promise.all(
      [actorSessionId, otherSessionId, ...targetSessionIds].map(sessionRow),
    ),
    audit: await authAuditRows(),
  };
}

beforeEach(async () => {
  const department = await insertDepartmentWithChannels("127 DB部署");
  actor = await insertUser("testuser_127_db_admin", department.id);
  member = await insertUser("testuser_127_db_member", department.id);
  target = await insertUser(loginId, department.id);
  await makeGlobalAdmin(actor);
  await setUserPassword(target, TEST_PASSWORD_HASH);
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?")
    .bind(displayName, target)
    .run();
  actorSessionId = (await insertSession(actor, { createdAt })).id;
  otherSessionId = (await insertSession(member, { createdAt })).id;
  const sessions = await Promise.all([
    insertSession(target, { createdAt }),
    insertSession(target, { createdAt }),
    insertSession(target, { createdAt, revokedAt }),
  ]);
  targetSessionIds = sessions.map(({ id }) => id);
});

afterEach(async () => {
  await env.DB.exec("DROP TRIGGER IF EXISTS unit_fail_127_audit");
  await cleanupAuthTestData();
  await cleanupDepartmentTestData();
});

it("#127 AC-1e: 規則の確認に必要な対象の事実だけを読み、見つからなければ null", async () => {
  await withAccounts(env, async (repository) => {
    const state = await repository.findReissueState(target);
    expect(Object.keys(state ?? {}).sort()).toEqual([
      "credentialStamp",
      "displayName",
      "isActive",
      "loginId",
    ]);
    expect(state?.credentialStamp === TEST_PASSWORD_HASH).toBe(true);
    expect(state).toMatchObject({ isActive: true, loginId, displayName });
    expect(
      await repository.findReissueState("01JTEST127NONEXISTENT000001"),
    ).toBeNull();
  });
});

it("#127 AC-1d・1f・AC-3: 対象の認証情報とセッションを更新し、監査を同時に1件だけ記録する", async () => {
  const before = await snapshot();
  await reissue();
  const after = await snapshot();
  expect(after.user?.password_hash === passwordHash).toBe(true);
  expect(after.user?.must_change_password).toBe(1);
  expect(after.sessions.slice(0, 2)).toEqual(before.sessions.slice(0, 2));
  expect(after.sessions.slice(2).map((session) => session?.revoked_at)).toEqual(
    [now.toISOString(), now.toISOString(), revokedAt],
  );
  expect(after.audit).toHaveLength(1);
  expect(after.audit[0]).toMatchObject({
    actor_id: actor,
    action: "account.password_reissue",
    target_type: "user",
    target_id: target,
    trace_id: traceId,
    result: "success",
    detail: null,
  });
  const newSessionId = "unit-127-stale-login";
  expect(
    await withAuth(env, (repository) =>
      repository.createSession({
        sessionId: newSessionId,
        userId: target,
        passwordHash: TEST_PASSWORD_HASH,
        previousSessionId: null,
        accountKey: "unit-127-account-key",
        now,
        traceId,
      }),
    ),
  ).toBe(false);
  expect(await sessionRow(newSessionId)).toBeNull();
});

async function inactive(userId: string) {
  await env.DB.prepare(
    "UPDATE users SET is_active = 0, department_id = NULL WHERE id = ?",
  )
    .bind(userId)
    .run();
}

const preconditions: [
  string,
  () => Partial<AccountReissueInput> | Promise<Partial<AccountReissueInput>>,
][] = [
  [
    "対象が無効",
    async () => {
      await inactive(target);
      return {};
    },
  ],
  [
    "対象が本人",
    async () => {
      await setUserPassword(actor, TEST_PASSWORD_HASH);
      const self = await env.DB.prepare(
        "SELECT display_name FROM users WHERE id = ?",
      )
        .bind(actor)
        .first<{ display_name: string }>();
      if (self === null) throw new Error("操作者のテストデータがありません");
      return { targetId: actor, expectedDisplayName: self.display_name };
    },
  ],
  [
    "操作者に権限がない",
    () => ({ actorId: member, actorSessionId: otherSessionId }),
  ],
  [
    "操作者が無効",
    async () => {
      await inactive(actor);
      return {};
    },
  ],
  [
    "ハッシュが変わった",
    () => ({ expectedCredentialStamp: "unit-127-stale-hash" }),
  ],
  [
    "表示名が変わった",
    () => ({ expectedDisplayName: "[UNIT_TEST]127 変更済み" }),
  ],
  [
    "セッションが失効済み",
    async () => {
      await env.DB.prepare("UPDATE sessions SET revoked_at = ? WHERE id = ?")
        .bind(revokedAt, actorSessionId)
        .run();
      return {};
    },
  ],
  [
    "セッションの無操作時間が30分",
    async () => {
      await env.DB.prepare(
        "UPDATE sessions SET last_active_at = ? WHERE id = ?",
      )
        .bind("2026-12-08T00:30:00.000Z", actorSessionId)
        .run();
      return {};
    },
  ],
  [
    "セッションを作って24時間",
    async () => {
      await env.DB.prepare("UPDATE sessions SET created_at = ? WHERE id = ?")
        .bind("2026-12-07T01:00:00.000Z", actorSessionId)
        .run();
      return {};
    },
  ],
  ["別の社員のセッション", () => ({ actorSessionId: otherSessionId })],
];

it.each(preconditions)(
  "#127 AC-1f: %sの場合は更新を取り消す",
  async (_label, prepare) => {
    const overrides = await prepare();
    const before = await snapshot();
    await expect(reissue(overrides)).rejects.toBeInstanceOf(
      AccountStateChangedError,
    );
    expect(await snapshot()).toEqual(before);
  },
);

it("#127 AC-1f: 監査の書き込みが失敗すると同じ batch の変更がすべて取り消される", async () => {
  await env.DB.exec(
    "CREATE TRIGGER unit_fail_127_audit BEFORE INSERT ON audit_logs WHEN NEW.action = 'account.password_reissue' BEGIN SELECT RAISE(ABORT, 'unit_fail_127_audit'); END",
  );
  const before = await snapshot();
  const error = await reissue().catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(AccountStateChangedError);
  expect(await snapshot()).toEqual(before);
});
