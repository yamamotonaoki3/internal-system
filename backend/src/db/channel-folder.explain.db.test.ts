import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupFolderScenario,
  folderChannel,
  insertFolder,
  insertFolderItem,
  seedFolderScenario,
  type FolderRepositoryContract,
  type FolderScenario,
} from "../../test/channel-folder-fixtures";
import { createChannelFolderRepository } from "./channel-folder.repository";
import { withDatabase } from "./database";

type Recorded = { sql: string; params: unknown[] };

// 先例 audit-log.repository.explain.db.test.ts と同じく、実際に発行したSELECTを検査する。
function recordingDb(statements: Recorded[]): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare")
        return (query: string) => {
          const entry: Recorded = { sql: query, params: [] };
          statements.push(entry);
          return new Proxy(target.prepare(query), {
            get(stmt, key) {
              if (key === "bind")
                return (...values: unknown[]) => {
                  entry.params = values;
                  return stmt.bind(...values);
                };
              const value: unknown = Reflect.get(stmt, key, stmt);
              return typeof value === "function" ? value.bind(stmt) : value;
            },
          });
        };
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

let s: FolderScenario;
beforeEach(async () => {
  s = await seedFolderScenario();
});
afterEach(cleanupFolderScenario);

async function recordedList(
  view: "normal" | "manage",
  scope: string | null = s.deptA,
) {
  const statements: Recorded[] = [];
  await withDatabase({ ...env, DB: recordingDb(statements) }, (db) => {
    const repository: FolderRepositoryContract =
      createChannelFolderRepository(db);
    return repository.list(s.admin, scope, { view, limit: 20 });
  });
  return statements.filter((entry) => /^\s*select/i.test(entry.sql));
}

async function explain(entry: Recorded) {
  return (
    await env.DB.prepare(`EXPLAIN QUERY PLAN ${entry.sql}`)
      .bind(...entry.params)
      .all<{ detail: string }>()
  ).results
    .map((row: { detail: string }) => row.detail)
    .join("\n");
}

describe("#418 2-7 AC-2: 一覧の実行計画とSQLの回数", () => {
  it.each(["normal", "manage"] as const)(
    "#418 2-7 AC-2: DB-10 %sのフォルダ一覧は並びの一意索引、チャンネルのLEFT JOINは主キーを使う",
    async (view) => {
      const folder = await insertFolder(s.deptA, s.admin, "索引");
      await insertFolderItem(
        folder,
        await folderChannel(s.deptA, "索引チャンネル"),
      );
      const queries = await recordedList(view);
      const folders = queries.filter(
        (entry) =>
          /\bfrom\s+"?channel_folders"?\b/i.test(entry.sql) &&
          !/\bfrom\s+"?channels"?\b/i.test(entry.sql),
      );
      const channels = queries.filter((entry) =>
        /\bfrom\s+"?channels"?\b/i.test(entry.sql),
      );
      expect(queries).toHaveLength(2);
      expect(folders).toHaveLength(1);
      expect(channels).toHaveLength(1);
      const folderQuery = folders[0];
      const channelQuery = channels[0];
      if (!folderQuery || !channelQuery)
        throw new Error("一覧のSELECTが不足しています");
      const folderPlan = await explain(folderQuery);
      expect(folderPlan).toContain("INDEX channel_folders_scope_order_unique");
      expect(folderPlan).not.toContain("USE TEMP B-TREE FOR ORDER BY");
      expect(folderQuery.sql).toMatch(/\blimit\b/i);
      expect(folderQuery.sql).not.toMatch(/\boffset\b/i);
      expect(channelQuery.sql).toMatch(
        /left\s+join\s+"?channel_folder_items"?\b/i,
      );
      expect(await explain(channelQuery)).toMatch(
        /(?:INDEX sqlite_autoindex_channel_folder_items_1|PRIMARY KEY).*\(channel_id=\?\).*LEFT-JOIN/i,
      );
    },
  );

  it("#418 2-7 AC-2: DB-10 行が増えてもフォルダとチャンネルの取得は各一回", async () => {
    await insertFolder(s.deptA, s.admin, "最初");
    const small = (await recordedList("manage")).length;
    for (let i = 2; i <= 21; i += 1) {
      const folder = await insertFolder(s.deptA, s.admin, `追加${i}`, i);
      await insertFolderItem(folder, await folderChannel(s.deptA, `追加${i}`));
    }
    expect((await recordedList("manage")).length).toBe(small);
    expect(small).toBe(2);
  });

  it("#418 2-7 AC-2: DB-10 会社直属でも並びの一意索引を使う", async () => {
    await insertFolder(null, s.admin, "会社の索引");
    const queries = await recordedList("manage", null);
    const query = queries.find((entry) =>
      /\bfrom\s+"?channel_folders"?\b/i.test(entry.sql),
    );
    if (!query) throw new Error("会社直属のSELECTがありません");
    expect(await explain(query)).toContain(
      "INDEX channel_folders_scope_order_unique",
    );
  });
});
