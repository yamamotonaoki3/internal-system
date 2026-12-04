import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import {
  cleanupProfileTestData,
  insertProfileUser,
  newProfileContext,
} from "../../test/profile-fixtures";
import { insertDepartment } from "../../test/role-fixtures";

it("#141 AC-6: 従来の社員を保持したままアバターの列と再試行の表を足す", async () => {
  const testEnv = env as typeof env & {
    MIGRATION_UPGRADE_DB: D1Database;
    TEST_MIGRATIONS: D1Migration[];
  };
  const db = testEnv.MIGRATION_UPGRADE_DB;
  const migrations = testEnv.TEST_MIGRATIONS;
  const index = migrations.findIndex(({ queries }) =>
    queries.some((query) =>
      /ALTER TABLE .?users.? ADD (?:COLUMN )?.?avatar_key/i.test(query),
    ),
  );
  const target = migrations[index];
  if (target === undefined)
    throw new Error("#141 のマイグレーションがありません");
  await applyD1Migrations(db, migrations.slice(0, index));
  try {
    const department = await insertDepartment("アバター移行試験");
    const id = await insertProfileUser(
      newProfileContext(),
      "testuser_avatar_upgrade",
      department,
    );
    await db.prepare("PRAGMA defer_foreign_keys = ON").run();
    for (const [table, key] of [
      ["departments", department],
      ["users", id],
    ] as const) {
      const { results } = await db
        .prepare(`PRAGMA table_info(${table})`)
        .all<{ name: string }>();
      const columns = results.map(({ name }) => `"${name}"`).join(", ");
      const row = await env.DB.prepare(
        `SELECT ${columns} FROM ${table} WHERE id = ?`,
      )
        .bind(key)
        .first();
      if (row === null) throw new Error("移行試験の元の行がありません");
      await db
        .prepare(
          `INSERT INTO ${table} (${columns}) VALUES (${results.map(() => "?").join(", ")})`,
        )
        .bind(...results.map(({ name }) => row[name]))
        .run();
    }
    const before = await db
      .prepare("SELECT * FROM users WHERE id = ?")
      .bind(id)
      .first();
    expect(before).toMatchObject({ id, login_id: "testuser_avatar_upgrade" });
    const count = await db
      .prepare("SELECT COUNT(*) AS total FROM users")
      .first<number>("total");
    await applyD1Migrations(db, [target]);
    expect(
      await db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first(),
    ).toEqual({ ...before, avatar_key: null });
    expect(
      await db
        .prepare("SELECT COUNT(*) AS total FROM users")
        .first<number>("total"),
    ).toBe(count);
    expect(
      await db
        .prepare("SELECT COUNT(*) AS total FROM avatar_cleanup_queue")
        .first<number>("total"),
    ).toBe(0);
  } finally {
    await cleanupProfileTestData();
  }
});
