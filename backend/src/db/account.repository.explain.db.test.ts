import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import {
  cleanupRoleTestData,
  insertDepartment,
  insertUser,
} from "../../test/role-fixtures";
import { decodeCursor } from "../lib/cursor";
import { withAccounts, type AccountListOptions } from "./account.repository";

type Statement = { sql: string; params: unknown[] };

function recordingDb(statements: Statement[]): D1Database {
  return new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (query: string) => {
          const entry: Statement = { sql: query, params: [] };
          statements.push(entry);
          return new Proxy(target.prepare(query), {
            get(statement, key) {
              if (key === "bind") {
                return (...values: unknown[]) => {
                  entry.params = values;
                  return statement.bind(...values);
                };
              }
              const value: unknown = Reflect.get(statement, key, statement);
              return typeof value === "function"
                ? value.bind(statement)
                : value;
            },
          });
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function recordList(options: AccountListOptions) {
  const statements: Statement[] = [];
  const page = await withAccounts(
    { ...env, DB: recordingDb(statements) },
    (repository) => repository.listAdmin(options),
  );
  const selects = statements.filter(({ sql }) => /^\s*select\b/i.test(sql));
  expect(selects).toHaveLength(1);
  const [select] = selects;
  if (select === undefined) throw new Error("一覧のSELECTがありません");
  return { page, select };
}

afterEach(cleanupRoleTestData);

it("#463 AC-2: 1ページを1回で取得し、検索語と部署はパラメータで渡す", async () => {
  const department = await insertDepartment("463実行計画部署");
  const other = await insertDepartment("463実行計画の別部署");
  const first = await insertUser("testuser_463_plan_a", department);
  await insertUser("testuser_463_plan_b", other);
  const last = await insertUser("testuser_463_plan_c", department);
  const q = "463_PLAN";
  const options = {
    q,
    departmentId: department,
    state: "active",
    limit: 1,
  } as const;
  const { page, select } = await recordList(options);
  for (const value of [q, department]) {
    expect(select.sql).not.toContain(value);
    expect(select.params).toContain(value);
  }
  expect(page.items.map((item) => item.id)).toEqual([first]);
  if (page.nextCursor === null) throw new Error("次のカーソルがありません");
  const cursor = decodeCursor(page.nextCursor);
  expect(cursor).toEqual({ v: "testuser_463_plan_a", id: first });
  const next = await recordList({ ...options, cursor });
  expect(next.page.items.map((item) => item.id)).toEqual([last]);
  expect(next.page.nextCursor).toBeNull();

  const measurements = [
    ["条件なし", { limit: 20 }],
    ["検索語", { limit: 20, q }],
    ["部署", { limit: 20, departmentId: department }],
    ["部署・状態・検索語", options],
  ] as const;
  for (const [label, filter] of measurements) {
    const measured = await recordList(filter);
    const details = await env.DB.prepare(
      `EXPLAIN QUERY PLAN ${measured.select.sql}`,
    )
      .bind(...measured.select.params)
      .all<{ detail: string }>();
    console.info(
      label,
      details.results.map((entry) => entry.detail).join(" / "),
    );
  }
});
