import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import cleanupSql from "../../db/seeds/cleanup.sql?raw";
import {
  cleanupFolderScenario,
  folderChannel,
  insertFolder,
  insertFolderItem,
  seedFolderScenario,
  type FolderScenario,
} from "../../test/channel-folder-fixtures";

let s: FolderScenario;
beforeEach(async () => {
  s = await seedFolderScenario();
});
afterEach(cleanupFolderScenario);

describe("#418 2-7 AC-7: 共通の後始末SQL", () => {
  it("#418 2-7 AC-7: DB-11 後始末は所属を先に消し、フォルダと中の行の残数を0と報告する", async () => {
    // 共通cleanupが定める部署の接頭辞を使い、会社直属は作成者の識別子で対象にする。
    for (const [index, id] of [s.deptA, s.deptB, s.inactiveDept].entries())
      await env.DB.prepare(
        "UPDATE departments SET name = ?, name_normalized = ? WHERE id = ?",
      )
        .bind(
          `[UNIT_TEST]418後始末${index}`,
          `[unit_test]418後始末${index}`,
          id,
        )
        .run();
    const deptFolder = await insertFolder(s.deptA, s.ownerA, "後始末部署");
    const companyFolder = await insertFolder(null, s.admin, "後始末会社");
    const channel = await folderChannel(s.deptA, "後始末の所属");
    await insertFolderItem(deptFolder, channel);
    await insertFolderItem(
      companyFolder,
      await folderChannel(null, "会社の所属"),
    );
    // 会社直属チャンネルはフォルダ削除後も存続するため、共通cleanupの対象外の行は後で専用cleanupが消す。
    const statements = cleanupSql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .split(/;\s*\n/)
      .map((text) => text.trim().replace(/;$/, ""))
      .filter(Boolean);
    const results = await env.DB.batch(
      statements.map((text) => env.DB.prepare(text)),
    );
    const reported: Record<string, unknown> = {};
    for (const result of results)
      for (const row of result.results) Object.assign(reported, row);
    expect(reported.remaining_channel_folders).toBe(0);
    expect(reported.remaining_channel_folder_items).toBe(0);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM channel_folders WHERE id IN (?, ?)",
      )
        .bind(deptFolder, companyFolder)
        .first(),
    ).toEqual({ n: 0 });
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM channel_folder_items WHERE folder_id IN (?, ?)",
      )
        .bind(deptFolder, companyFolder)
        .first(),
    ).toEqual({ n: 0 });
  });
});
