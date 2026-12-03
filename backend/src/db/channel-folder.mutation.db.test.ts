import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanupFolderScenario,
  disableFolderUser,
  FOLDER_TAG,
  folderAudits,
  folderRows,
  folderSnapshot,
  folderTrace,
  insertFolder,
  seedFolderScenario,
  type FolderScenario,
} from "../../test/channel-folder-fixtures";
import {
  ChannelFolderConflictError,
  createChannelFolderRepository,
} from "./channel-folder.repository";
import { withDatabase } from "./database";

let s: FolderScenario;
beforeEach(async () => {
  s = await seedFolderScenario();
});
afterEach(async () => {
  vi.restoreAllMocks();
  try {
    await env.DB.exec("DROP TRIGGER IF EXISTS unit_test_418_order_collision");
  } finally {
    await cleanupFolderScenario();
  }
});

describe("#418 2-7: 残った変異の判定に基づくRepositoryの境界", () => {
  it("#418 2-7 AC-2: 変異 S048・S051・S052・S054・S055 作成時の実際の並びの一意制約違反では業務と監査を取り消す", async () => {
    await insertFolder(s.deptA, s.ownerA, "先行");
    const before = await folderSnapshot(s.deptA);
    // 最大値の読み取りとINSERTの間に同じ並びの値を使う操作を再現する。
    await env.DB.exec(
      "CREATE TRIGGER unit_test_418_order_collision BEFORE INSERT ON channel_folders WHEN NEW.name = '[UNIT_TEST_418]DB並び競合' BEGIN UPDATE channel_folders SET sort_order = NEW.sort_order WHERE department_id IS NEW.department_id AND name = '[UNIT_TEST_418]DB先行'; END",
    );
    await expect(
      withDatabase(env, (db) =>
        createChannelFolderRepository(db).create({
          id: "01J418FXDR0000000000000000",
          departmentId: s.deptA,
          name: `${FOLDER_TAG}並び競合`,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ),
    ).rejects.toBeInstanceOf(ChannelFolderConflictError);
    expect(await folderSnapshot(s.deptA)).toEqual(before);
  });

  it("#418 2-7 AC-1: 変異 S057・S058・S059・S060・S061 操作者の有効性は本人の現在値を読み、不存在と無効を拒む", async () => {
    await withDatabase(env, async (db) => {
      const repo = createChannelFolderRepository(db);
      expect(await repo.isUserActive(s.ownerA)).toBe(true);
      expect(await repo.isUserActive(s.inactive)).toBe(false);
      expect(await repo.isUserActive("01J418USER0000000000000000")).toBe(false);
      await disableFolderUser(s.ownerA);
      expect(await repo.isUserActive(s.ownerA)).toBe(false);
      expect(await repo.isUserActive(s.admin)).toBe(true);
    });
  });

  it.each([
    {
      mutants: "S023・S024・S025",
      direction: "up" as const,
      neighborIndex: 1,
      neighborOrder: 5,
    },
    {
      mutants: "S022・S024",
      direction: "down" as const,
      neighborIndex: 3,
      neighborOrder: 14,
    },
  ])(
    "#418 2-7 AC-2: 変異 $mutants $directionでは候補が複数でも最も近い隣を選ぶ",
    async ({ direction, neighborIndex, neighborOrder }) => {
      const ids: string[] = [];
      for (const order of [2, 5, 9, 14, 20])
        ids.push(await insertFolder(s.deptA, s.ownerA, `隣${order}`, order));
      const middle = ids[2];
      if (middle === undefined) throw new Error("中央のフォルダがありません");
      const neighbor = await withDatabase(env, (db) =>
        createChannelFolderRepository(db).findNeighbor(
          { id: middle, departmentId: s.deptA, sortOrder: 9 },
          direction,
        ),
      );
      expect(neighbor).toMatchObject({
        id: ids[neighborIndex],
        sortOrder: neighborOrder,
        version: 1,
      });
    },
  );

  it.each(["up", "down"] as const)(
    "#418 2-7 AC-2: 変異 S026・S027・S028・S067・S068・S069 %sへの交換は隣の2行だけを昇順で返し、他の候補を動かさない",
    async (direction) => {
      const a = await insertFolder(s.deptA, s.ownerA, "候補2", 2);
      const b = await insertFolder(s.deptA, s.ownerA, "候補5", 5);
      const c = await insertFolder(s.deptA, s.ownerA, "中央9", 9);
      const d = await insertFolder(s.deptA, s.ownerA, "候補14", 14);
      const e = await insertFolder(s.deptA, s.ownerA, "候補20", 20);
      const result = await withDatabase(env, (db) =>
        createChannelFolderRepository(db).move({
          folderId: c,
          neighborId: direction === "up" ? b : d,
          direction,
          version: 1,
          neighborVersion: 1,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      );
      expect(
        result?.items.map(({ id, sortOrder, version }) => ({
          id,
          sortOrder,
          version,
        })),
      ).toEqual(
        direction === "up"
          ? [
              { id: c, sortOrder: 5, version: 2 },
              { id: b, sortOrder: 9, version: 2 },
            ]
          : [
              { id: d, sortOrder: 9, version: 2 },
              { id: c, sortOrder: 14, version: 2 },
            ],
      );
      expect(
        (await folderRows(s.deptA)).map(({ id, sort_order, version }) => ({
          id,
          sort_order,
          version,
        })),
      ).toEqual(
        direction === "up"
          ? [
              { id: a, sort_order: 2, version: 1 },
              { id: c, sort_order: 5, version: 2 },
              { id: b, sort_order: 9, version: 2 },
              { id: d, sort_order: 14, version: 1 },
              { id: e, sort_order: 20, version: 1 },
            ]
          : [
              { id: a, sort_order: 2, version: 1 },
              { id: b, sort_order: 5, version: 1 },
              { id: d, sort_order: 9, version: 2 },
              { id: c, sort_order: 14, version: 2 },
              { id: e, sort_order: 20, version: 1 },
            ],
      );
      const audits = await folderAudits();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        action: "channel_folder.move",
        target_id: c,
      });
      expect(JSON.parse(audits[0]?.detail ?? "null")).toEqual({
        direction,
        neighborId: direction === "up" ? b : d,
      });
    },
  );

  it("#418 2-7 AC-2: 変異 S063 読み取り後に対象が消えた並べ替えを空の成功にしない", async () => {
    const folderId = await insertFolder(s.deptA, s.ownerA, "消失1");
    const neighborId = await insertFolder(s.deptA, s.ownerA, "消失2", 2);
    await withDatabase(env, async (db) => {
      const originalBatch = db.batch.bind(db);
      vi.spyOn(db, "batch").mockImplementationOnce(async (queries) => {
        // Repositoryが両方のフォルダを読んだ後、書き込みの直前に削除を確定する。
        await env.DB.prepare("DELETE FROM channel_folders WHERE id = ?")
          .bind(folderId)
          .run();
        return originalBatch(queries);
      });
      expect(
        await createChannelFolderRepository(db).move({
          folderId,
          neighborId,
          direction: "down",
          version: 1,
          neighborVersion: 1,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ).toBeNull();
    });
    expect(
      (await folderRows(s.deptA)).map(({ id, sort_order, version }) => ({
        id,
        sort_order,
        version,
      })),
    ).toEqual([{ id: neighborId, sort_order: 2, version: 1 }]);
    expect(await folderAudits()).toEqual([]);
  });
});
