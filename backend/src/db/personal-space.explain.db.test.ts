import { env } from "cloudflare:workers";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  cleanupPersonalSpace,
  insertPersonalFolder,
  seedPeople,
} from "../../test/personal-space-fixtures";
import { personalItemsSelect } from "./personal-item.sql";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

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
