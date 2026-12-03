import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupFolderScenario,
  FOLDER_TAG,
  folderChannel,
  insertFolder,
  insertFolderItem,
  seedFolderScenario,
  type FolderScenario,
} from "../../test/channel-folder-fixtures";
import { testId } from "../../test/role-fixtures";

let s: FolderScenario;
beforeEach(async () => {
  s = await seedFolderScenario();
});
afterEach(cleanupFolderScenario);

describe("#418 2-7 AC-4・AC-9: 共通フォルダのDB制約", () => {
  it("#418 2-7 AC-4: DB-01 入れ子の列はなく、チャンネルは1つのフォルダだけに所属する", async () => {
    const columns: { name: string }[] = (
      await env.DB.prepare("PRAGMA table_info(channel_folders)").all<{
        name: string;
      }>()
    ).results;
    expect(columns.map((column) => column.name).sort()).toEqual([
      "created_at",
      "created_by",
      "department_id",
      "id",
      "name",
      "name_key",
      "sort_order",
      "updated_at",
      "version",
    ]);
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    const channel = await folderChannel(s.deptA, "共通");
    await insertFolderItem(a, channel);
    await expect(insertFolderItem(b, channel)).rejects.toThrow(
      /UNIQUE constraint failed: channel_folder_items.channel_id/,
    );
    expect(
      (
        await env.DB.prepare(
          "SELECT folder_id FROM channel_folder_items WHERE channel_id = ?",
        )
          .bind(channel)
          .first<{ folder_id: string }>()
      )?.folder_id,
    ).toBe(a);
  });

  it("#418 2-7 AC-9: DB-02 名前の比較キーは同じ部署・会社直属の中でだけ一意", async () => {
    await insertFolder(s.deptA, s.admin, "Test");
    await expect(insertFolder(s.deptA, s.admin, "TEST", 2)).rejects.toThrow(
      /UNIQUE constraint failed/,
    );
    await expect(insertFolder(s.deptB, s.admin, "TEST")).resolves.toEqual(
      expect.any(String),
    );
    await expect(insertFolder(null, s.admin, "TEST")).resolves.toEqual(
      expect.any(String),
    );
    await expect(insertFolder(null, s.admin, "test", 2)).rejects.toThrow(
      /UNIQUE constraint failed/,
    );
  });

  it.each(["", "x".repeat(51)])(
    "#418 2-7 AC-9: DB-02 DBも名前の長さの境界を拒否する（%s）",
    async (name) => {
      await expect(
        env.DB.prepare(
          "INSERT INTO channel_folders (id, department_id, name, name_key, sort_order, created_by) VALUES (?, ?, ?, ?, 1, ?)",
        )
          .bind(testId("BADFLDR"), s.deptA, name, name, s.admin)
          .run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    },
  );

  it("#418 2-7 AC-4: DB-01 参照先のないフォルダ・チャンネルは入れられない", async () => {
    const folder = await insertFolder(s.deptA, s.admin, "外部キー");
    const channel = await folderChannel(s.deptA, "外部キー");
    await expect(insertFolderItem(testId("MISSING"), channel)).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(insertFolderItem(folder, testId("MISSING"))).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(
      (
        await env.DB.prepare("SELECT name FROM channel_folders WHERE id = ?")
          .bind(folder)
          .first<{ name: string }>()
      )?.name,
    ).toBe(`${FOLDER_TAG}外部キー`);
  });
});
