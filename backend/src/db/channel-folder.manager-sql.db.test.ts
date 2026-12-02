import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupFolderScenario,
  disableFolderUser,
  folderChannel,
  insertFolder,
  insertFolderItem,
  listFolders,
  removeFolderOwner,
  seedFolderScenario,
  type FolderScenario,
} from "../../test/channel-folder-fixtures";
import { channelFolderManagerSql } from "./channel-folder.sql";
import { withDatabase } from "./database";

let s: FolderScenario;
beforeEach(async () => {
  s = await seedFolderScenario();
});
afterEach(cleanupFolderScenario);

describe("#418 2-7 AC-1・AC-3: 行を読む時点の管理資格", () => {
  it.each([
    ["admin", "deptA", true],
    ["admin", "deptB", true],
    ["admin", "company", true],
    ["admin", "inactiveDept", true],
    ["ownerA", "deptA", true],
    ["ownerA", "deptB", false],
    ["ownerA", "company", false],
    ["ownerB", "deptA", false],
    ["ownerB", "deptB", true],
    ["ownerB", "company", false],
    ["member", "deptA", false],
    ["member", "company", false],
    ["inactive", "deptA", false],
  ] as const)(
    "#418 2-7 AC-1: DB-03 %sの%sに対する管理資格は%s",
    async (actor, scope, expected) => {
      const departmentId = scope === "company" ? null : s[scope];
      const rows = await withDatabase(env, (db) =>
        db.all<{ allowed: number }>(
          sql`SELECT CASE WHEN ${channelFolderManagerSql(s[actor], departmentId)} THEN 1 ELSE 0 END AS allowed`,
        ),
      );
      expect(rows).toEqual([{ allowed: expected ? 1 : 0 }]);
    },
  );

  it.each(["ownerA", "admin"] as const)(
    "#418 2-7 AC-1: DB-03 無効になった%sは割り当てが残っていても管理できない",
    async (actor) => {
      await disableFolderUser(s[actor]);
      const rows = await withDatabase(env, (db) =>
        db.all<{ allowed: number }>(
          sql`SELECT CASE WHEN ${channelFolderManagerSql(s[actor], s.deptA)} THEN 1 ELSE 0 END AS allowed`,
        ),
      );
      expect(rows).toEqual([{ allowed: 0 }]);
    },
  );

  it.each(["オーナー交代", "オーナー無効化", "全体管理者無効化"] as const)(
    "#418 2-7 AC-1・AC-3: DB-17 %sが確定した後のSELECTは非公開の名前もIDも返さない",
    async (change) => {
      const folder = await insertFolder(s.deptA, s.ownerA, "非公開の管理");
      const channel = await folderChannel(s.deptA, "非公開の名前", {
        visibility: "private",
      });
      const unfiled = await folderChannel(s.deptA, "未分類の非公開", {
        visibility: "private",
      });
      await insertFolderItem(folder, channel);
      const actor = change === "全体管理者無効化" ? s.admin : s.ownerA;
      const before = await listFolders(actor, s.deptA, "manage");
      expect(before.items[0]?.channels.map((item) => item.id)).toEqual([
        channel,
      ]);
      expect(before.unfiledChannels.map((item) => item.id)).toEqual([unfiled]);
      if (change === "オーナー交代") await removeFolderOwner(actor);
      else await disableFolderUser(actor);
      const page = await listFolders(actor, s.deptA, "manage");
      expect(page).toEqual({
        items: [],
        unfiledChannels: [],
        nextCursor: null,
      });
      for (const hidden of [
        folder,
        channel,
        unfiled,
        "非公開の名前",
        "未分類の非公開",
      ])
        expect(JSON.stringify(page)).not.toContain(hidden);
    },
  );

  it("#418 2-7 AC-1: DB-17 全体管理者は無効な部署の非公開も管理できる", async () => {
    const folder = await insertFolder(s.inactiveDept, s.admin, "無効部署");
    const channel = await folderChannel(s.inactiveDept, "無効部署非公開", {
      visibility: "private",
    });
    await insertFolderItem(folder, channel);
    expect(
      (
        await listFolders(s.admin, s.inactiveDept, "manage")
      ).items[0]?.channels.map((item) => item.id),
    ).toEqual([channel]);
  });
});
