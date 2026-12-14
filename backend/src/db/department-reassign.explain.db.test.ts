import { env } from "cloudflare:workers";
import { sql, type SQL } from "drizzle-orm";
import { expect, it } from "vitest";
import { testId } from "../../test/role-fixtures";
import { withDatabase } from "./database";
import {
  reassignedCaseRows,
  reassignedRequestRows,
  reassignmentPageSql,
  reassignmentUnchanged,
} from "./department-reassign.sql";

it("#154 AC-1: 対象の一覧と付け替えは担当部署の索引を使う", () =>
  withDatabase(env, async (db) => {
    const input = {
      id: testId("DEPT"),
      actorId: testId("USER"),
      toDepartmentId: testId("DEST"),
      overrides: [],
    };
    async function explain(statement: SQL) {
      return (
        await db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${statement}`)
      )
        .map(({ detail }) => detail)
        .join("\n");
    }
    const caseIndex =
      /USING (?:COVERING )?INDEX case_departments_department_id_idx/;
    const requestIndex =
      /USING (?:COVERING )?INDEX case_creation_request_departments_department_id_idx/;
    const page = await explain(
      reassignmentPageSql(input.id, input.actorId, { limit: 20 }),
    );
    const guard = await explain(
      sql`SELECT ${reassignmentUnchanged(input, { targetSet: "[]", recipientSet: "[]" })}`,
    );
    for (const plan of [page, guard]) {
      expect(plan).toMatch(caseIndex);
      expect(plan).toMatch(requestIndex);
    }
    expect(await explain(reassignedCaseRows(input))).toMatch(caseIndex);
    expect(await explain(reassignedRequestRows(input))).toMatch(requestIndex);
  }));
