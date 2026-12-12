import { env } from "cloudflare:workers";
import { sql, type SQL } from "drizzle-orm";
import { expect, it } from "vitest";
import { testId } from "../../test/role-fixtures";
import { voidPendingChangeRequestsOfDepartment } from "./change-request.sql";
import { withDatabase } from "./database";
import { deactivationStatusSql } from "./department-deactivation.sql";
import { voidPendingEmergencyRequestsOfDepartment } from "./emergency-deletion.sql";

it("#154 2-1 AC-14・7-2 AC-6⑤・AC-7⑦: 条件と未処理の行の更新は担当部署と部屋の索引を使う", () =>
  withDatabase(env, async (db) => {
    const id = testId("DEPT");
    const now = "2026-12-12T00:00:00.000Z";
    async function explain(statement: SQL) {
      return (
        await db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${statement}`)
      )
        .map(({ detail }) => detail)
        .join("\n");
    }
    const conditions = await explain(deactivationStatusSql(id, testId("USER")));
    for (const index of [
      "sqlite_autoindex_departments_1",
      "users_directory_idx",
      "case_departments_department_id_idx",
      "case_creation_request_departments_department_id_idx",
    ])
      expect(conditions).toContain(index);

    for (const statement of [
      voidPendingChangeRequestsOfDepartment(db, id, now),
      voidPendingEmergencyRequestsOfDepartment(db, id, now),
    ]) {
      const plan = await explain(statement.getSQL());
      expect(plan).toMatch(/channels_department_(?:id_idx|purpose_unique)/);
      expect(plan).toContain("messages_room_id_id_idx");
    }
  }));
