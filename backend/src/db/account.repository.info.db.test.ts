import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AUTH_TRACE_PREFIX,
  cleanupAuthTestData,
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
  type AccountInfoChanges,
  type AccountInfoField,
} from "./account.repository";

const NOW = "2026-12-04T01:00:00.000Z";
const LATER = "2026-12-04T02:00:00.000Z";
const TRIGGER = "unit_test_221_info_audit_abort";
let admin: string;
let target: string;
let other: string;

function updateInfo(
  id: string,
  changes: AccountInfoChanges,
  changedFields: AccountInfoField[],
  now = NOW,
) {
  return withAccounts(env, (repo) =>
    repo.updateInfo({
      targetId: id,
      actorId: admin,
      now,
      traceId: `${AUTH_TRACE_PREFIX}${crypto.randomUUID()}`,
      changes,
      changedFields,
    }),
  );
}

function saved(id: string) {
  return env.DB.prepare(
    "SELECT email, email_normalized, email_verified_by, email_verified_at, job_title, extension FROM users WHERE id = ?",
  )
    .bind(id)
    .first();
}

async function auditDetails(id: string) {
  const { results } = await env.DB.prepare(
    "SELECT detail FROM audit_logs WHERE action = 'account.info_change' AND target_id = ? ORDER BY id",
  )
    .bind(id)
    .all<{ detail: string }>();
  return results.map((row) => JSON.parse(row.detail));
}

beforeEach(async () => {
  const { id } = await insertDepartmentWithChannels("221書き込み");
  admin = await insertUser("testuser_info_admin", id);
  target = await insertUser("testuser_info_target", id);
  other = await insertUser("testuser_info_other", id);
  await makeGlobalAdmin(admin);
});

afterEach(async () => {
  await cleanupAuthTestData();
  await cleanupDepartmentTestData();
});

describe("#221 社員情報と監査の書き込み", () => {
  it("#221 AC-1e T-14: 判定の後に対象が無効になると書き込まない", async () => {
    await env.DB.prepare(
      "UPDATE users SET is_active = 0, deactivated_at = ? WHERE id = ?",
    )
      .bind(NOW, target)
      .run();
    const before = await saved(target);
    await expect(
      updateInfo(target, { jobTitle: "更新不可" }, ["jobTitle"]),
    ).rejects.toBeInstanceOf(AccountStateChangedError);
    expect(await saved(target)).toEqual(before);
    expect(await auditDetails(target)).toEqual([]);
  });

  it.each(["割り当てを解除", "無効化"])(
    "#221 AC-1a T-15: 判定の後に操作者を%sすると書き込まない",
    async (state) => {
      if (state === "割り当てを解除") {
        await env.DB.prepare(
          "DELETE FROM user_role_assignments WHERE user_id = ?",
        )
          .bind(admin)
          .run();
      } else {
        await env.DB.prepare(
          "UPDATE users SET is_active = 0, deactivated_at = ? WHERE id = ?",
        )
          .bind(NOW, admin)
          .run();
      }
      const before = await saved(target);
      await expect(
        updateInfo(target, { extension: "123" }, ["extension"]),
      ).rejects.toBeInstanceOf(AccountStateChangedError);
      expect(await saved(target)).toEqual(before);
      expect(await auditDetails(target)).toEqual([]);
    },
  );

  it("#221 AC-1b T-16: 同じメールを別の社員に保存すると後の更新と監査は確定しない", async () => {
    const before = await saved(other);
    const email = "testuser_info_shared@example.com";
    await updateInfo(target, { email }, ["email"]);
    await expect(
      updateInfo(other, { email: email.toUpperCase(), jobTitle: "更新不可" }, [
        "email",
        "jobTitle",
      ]),
    ).rejects.toMatchObject({ name: "AccountConflictError", reason: "email" });
    expect(await saved(target)).toMatchObject({
      email,
      email_verified_by: admin,
      email_verified_at: NOW,
    });
    expect(await saved(other)).toEqual(before);
    expect(await auditDetails(target)).toEqual([
      { changedFields: "email", emailVerification: "admin" },
    ]);
    expect(await auditDetails(other)).toEqual([]);
  });

  it("#221 AC-2 T-17: 監査の挿入に失敗すると社員情報の更新も取り消す", async () => {
    const before = await saved(target);
    await env.DB.prepare(
      `CREATE TRIGGER ${TRIGGER} BEFORE INSERT ON audit_logs
      WHEN NEW.action = 'account.info_change'
      BEGIN SELECT RAISE(ABORT, 'unit_test_221_audit_failure'); END`,
    ).run();
    try {
      await expect(
        updateInfo(target, { extension: "123" }, ["extension"]),
      ).rejects.toThrow();
      expect(await saved(target)).toEqual(before);
      expect(await auditDetails(target)).toEqual([]);
    } finally {
      await env.DB.prepare(`DROP TRIGGER ${TRIGGER}`).run();
    }
  });

  it("#221 AC-1b T-18: 要求に無い項目とメールの確認情報を維持する", async () => {
    await updateInfo(
      target,
      { email: "testuser_info_new@example.com", extension: "123" },
      ["email", "extension"],
    );
    const before = await saved(target);
    await updateInfo(target, { jobTitle: "試験役職" }, ["jobTitle"], LATER);
    expect(await saved(target)).toEqual({ ...before, job_title: "試験役職" });
  });

  it("#221 AC-2 U-3: 事前の差分が空なら更新も監査も行わない", async () => {
    const before = await saved(target);
    await expect(
      updateInfo(target, { extension: "123" }, []),
    ).rejects.toBeInstanceOf(AccountStateChangedError);
    expect(await saved(target)).toEqual(before);
    expect(await auditDetails(target)).toEqual([]);
  });

  it("#221 AC-1・AC-2 U-3: 同じ項目を読んだ後の保存は後の要求が勝ち、別の項目も上書きしない", async () => {
    const original = "testuser_info_target@example.com";
    const before = await withAccounts(env, (repo) =>
      repo.findInfoState(target),
    );
    expect(before).toMatchObject({ email: original, extension: null });
    await updateInfo(
      target,
      {
        email: "testuser_info_first@example.com",
        jobTitle: "先に保存した役職",
      },
      ["email", "jobTitle"],
    );
    // 後の要求の事前の読み取りでは、メールは要求された値と同じだった。
    await updateInfo(
      target,
      { email: original, extension: "123" },
      ["extension"],
      LATER,
    );
    expect(await saved(target)).toMatchObject({
      email: original,
      job_title: "先に保存した役職",
      extension: "123",
      email_verified_at: LATER,
    });
    expect(await auditDetails(target)).toEqual([
      { changedFields: "email,jobTitle", emailVerification: "admin" },
      { changedFields: "email,extension", emailVerification: "admin" },
    ]);
  });

  it("#221 AC-1b・AC-2 U-3: 先の保存で同じメールになった場合は再確認や監査項目に含めない", async () => {
    const email = "testuser_info_new@example.com";
    await updateInfo(target, { email }, ["email"]);
    await updateInfo(
      target,
      { email, extension: "123" },
      ["email", "extension"],
      LATER,
    );
    expect(await saved(target)).toMatchObject({
      email,
      extension: "123",
      email_verified_at: NOW,
    });
    expect(await auditDetails(target)).toEqual([
      { changedFields: "email", emailVerification: "admin" },
      { changedFields: "extension" },
    ]);
  });
});
