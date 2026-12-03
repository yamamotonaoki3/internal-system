import { env } from "cloudflare:workers";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanupPersonalSpace,
  insertPersonalFolder,
  personalItemStatement,
  seedPeople,
} from "../../test/personal-space-fixtures";
import { testId } from "../../test/role-fixtures";
import { personalItemsSelect } from "./personal-item.sql";
import { withPersonalSpace } from "./personal-space.repository";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

async function recordStatements(run: () => Promise<unknown>) {
  const statements: { query: string; params: unknown[] }[] = [];
  const prepare = env.DB.prepare.bind(env.DB);
  const spy = vi.spyOn(env.DB, "prepare").mockImplementation((query) => {
    const statement = prepare(query);
    const bind = statement.bind.bind(statement);
    statement.bind = (...params: unknown[]) => {
      statements.push({ query, params });
      return bind(...params);
    };
    return statement;
  });
  try {
    await run();
    return statements;
  } finally {
    spy.mockRestore();
  }
}

it("#420 2-8 AC-2: フォルダは名前の一意索引から取得し、登録が増えても SQL の数は一定", async () => {
  const userId = people.a.userId;
  const folder = await insertPersonalFolder(
    userId,
    "[UNIT_TEST] 索引",
    "[unit_test] 索引",
  );
  const folders = await recordStatements(() =>
    withPersonalSpace(env, (repository) =>
      repository.listFolders(userId, { limit: 20 }),
    ),
  );
  const names = folders.find(({ query }) =>
    /from "personal_folders"/i.test(query),
  );
  if (!names) throw new Error("自分用フォルダを読む SQL がありません");
  const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${names.query}`)
    .bind(...names.params)
    .all<{ detail: string }>();
  expect(plan.results.map(({ detail }) => detail).join("\n")).toContain(
    "personal_folders_user_name_unique",
  );

  const readItems = () =>
    recordStatements(() =>
      withPersonalSpace(env, (repository) =>
        repository.listItems(userId, {
          folder,
          limit: 20,
          includeCase: true,
          includeDirect: true,
        }),
      ),
    );
  expect(await readItems()).toHaveLength(2);
  await env.DB.batch(
    Array.from({ length: 21 }, () => {
      const roomId = testId("420EXPLAINROOM");
      return personalItemStatement({
        id: testId("420EXPLAINITEM"),
        userId,
        type: "channel",
        targetId: roomId,
        roomId,
        folderId: folder,
      });
    }),
  );
  expect(await readItems()).toHaveLength(2);
});

it("#420 2-8 AC-2・AC-5: 登録の一覧は範囲の索引と元の主キーで引く", async () => {
  const folder = await insertPersonalFolder(
    people.a.userId,
    "[UNIT_TEST] 索引",
    "[unit_test] 索引",
  );
  const query = new SQLiteSyncDialect().sqlToQuery(
    personalItemsSelect(people.a.userId, {
      folder,
      limit: 20,
      includeCase: true,
      includeDirect: true,
    }),
  );
  const result = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
    .bind(...query.params)
    .all<{ detail: string }>();
  const plan = result.results.map((row) => row.detail).join("\n");
  expect(plan).toContain("personal_items_user_folder_id_idx");
  expect(plan).toMatch(/SEARCH \w+ USING INDEX sqlite_autoindex_messages_1/);
  expect(plan).toMatch(
    /SEARCH \w+ USING INDEX sqlite_autoindex_message_attachments_1/,
  );
});
