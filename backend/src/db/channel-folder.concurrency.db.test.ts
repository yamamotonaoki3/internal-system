import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupFolderScenario,
  createFolder,
  FOLDER_TAG,
  folderAudits,
  folderChannel,
  folderErrorText,
  folderItems,
  folderRows,
  folderSnapshot,
  folderTrace,
  insertFolder,
  insertFolderItem,
  seedFolderScenario,
  withFolders,
  type FolderScenario,
} from "../../test/channel-folder-fixtures";
import {
  ChannelFolderConflictError,
  FolderNameTakenError,
} from "./channel-folder.repository";

let s: FolderScenario;
beforeEach(async () => {
  s = await seedFolderScenario();
});
afterEach(async () => {
  try {
    await env.DB.exec(
      "DROP TRIGGER IF EXISTS unit_test_418_fail_after_temporary_order",
    );
  } finally {
    await cleanupFolderScenario();
  }
});

const outcome = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

function move(
  folderId: string,
  neighborId: string,
  direction: "up" | "down" = "down",
  version = 1,
  neighborVersion = 1,
) {
  return withFolders((r) =>
    r.move({
      folderId,
      neighborId,
      direction,
      version,
      neighborVersion,
      actorId: s.ownerA,
      traceId: folderTrace(),
    }),
  );
}
const remove = (folderId: string) =>
  withFolders((r) =>
    r.delete({ folderId, actorId: s.ownerA, traceId: folderTrace() }),
  );
const put = (folderId: string, channelId: string) =>
  withFolders((r) =>
    r.putChannel({
      folderId,
      channelId,
      actorId: s.ownerA,
      traceId: folderTrace(),
    }),
  );

async function expectHealthyOrders(expectedCount: number) {
  const rows = await folderRows(s.deptA);
  expect(rows).toHaveLength(expectedCount);
  expect(new Set(rows.map((row) => row.sort_order)).size).toBe(expectedCount);
  for (const row of rows) {
    expect(row.sort_order).toBeGreaterThan(0);
    expect(Number.isInteger(row.sort_order)).toBe(true);
    expect(row.version).toBeGreaterThan(0);
  }
  return rows;
}

describe("#418 2-7: 同時操作とbatchの原子性", () => {
  it("#418 2-7 AC-9: DB-13 同じ版からの改名は最初だけ成功し、後の監査も取り消す", async () => {
    const folder = await insertFolder(s.deptA, s.ownerA, "初期");
    const rename = (name: string) =>
      withFolders((r) =>
        r.rename({
          folderId: folder,
          name,
          version: 1,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      );
    expect(await rename(`${FOLDER_TAG}先の名前`)).toMatchObject({
      id: folder,
      name: `${FOLDER_TAG}先の名前`,
      version: 2,
    });
    const before = await folderSnapshot(s.deptA);
    await expect(rename(`${FOLDER_TAG}後の名前`)).rejects.toBeInstanceOf(
      ChannelFolderConflictError,
    );
    expect(await folderSnapshot(s.deptA)).toEqual(before);
    expect(await folderAudits()).toHaveLength(1);
  });

  it("#418 2-7 AC-4: DB-14 同じチャンネルを続けて移すと一行で、成功の監査は二件", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    const channel = await folderChannel(s.deptA, "移す");
    expect(await put(a, channel)).toBe(true);
    expect(await put(b, channel)).toBe(true);
    expect(await folderItems()).toEqual([
      { channel_id: channel, folder_id: b },
    ]);
    expect((await folderAudits()).map((row) => row.action)).toEqual([
      "channel_folder.channel_put",
      "channel_folder.channel_put",
    ]);
  });

  it.each(["削除が先", "入れるが先"] as const)(
    "#418 2-7 AC-4・AC-7: DB-15 %sでも所属や監査だけを残さない",
    async (order) => {
      const folder = await insertFolder(s.deptA, s.ownerA, "削除との順序");
      const channel = await folderChannel(s.deptA, "残るチャンネル");
      if (order === "削除が先") {
        expect(await remove(folder)).toBe(true);
        const before = await folderSnapshot(s.deptA);
        expect(await put(folder, channel)).toBe(false);
        expect(await folderSnapshot(s.deptA)).toEqual(before);
        expect(await folderAudits()).toHaveLength(1);
      } else {
        expect(await put(folder, channel)).toBe(true);
        expect(await remove(folder)).toBe(true);
        expect(await folderAudits()).toHaveLength(2);
      }
      expect(await folderRows(s.deptA)).toEqual([]);
      expect(await folderItems()).toEqual([]);
      expect(
        await env.DB.prepare("SELECT room_id FROM channels WHERE room_id = ?")
          .bind(channel)
          .first(),
      ).toEqual({ room_id: channel });
    },
  );

  it("#418 2-7 AC-2: DB-16 隣との交換は両方の版を進め、負の一時の値を残さない", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    const c = await insertFolder(s.deptA, s.ownerA, "C", 3);
    expect(await move(a, b)).not.toBeNull();
    expect(
      (await expectHealthyOrders(3)).map((row) => [
        row.id,
        row.sort_order,
        row.version,
      ]),
    ).toEqual([
      [b, 1, 2],
      [a, 2, 2],
      [c, 3, 1],
    ]);
    expect((await folderAudits()).map((row) => row.action)).toEqual([
      "channel_folder.move",
    ]);
  });

  it.each(["隣を削除", "隣を移動"] as const)(
    "#418 2-7 AC-2: DB-16 %sした後の古い要求は前提の失敗で全体を取り消す",
    async (change) => {
      const a = await insertFolder(s.deptA, s.ownerA, "A");
      const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
      const c = await insertFolder(s.deptA, s.ownerA, "C", 3);
      if (change === "隣を削除") expect(await remove(b)).toBe(true);
      else expect(await move(b, c)).not.toBeNull();
      const before = await folderSnapshot(s.deptA);
      await expect(move(a, b)).rejects.toBeInstanceOf(
        ChannelFolderConflictError,
      );
      expect(await folderSnapshot(s.deptA)).toEqual(before);
      await expectHealthyOrders(change === "隣を削除" ? 2 : 3);
    },
  );

  it("#418 2-7 AC-2: DB-16 自分が削除された後の並べ替えは0行で監査を残さない", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    expect(await remove(a)).toBe(true);
    const before = await folderSnapshot(s.deptA);
    expect(await move(a, b)).toBeNull();
    expect(await folderSnapshot(s.deptA)).toEqual(before);
  });

  it("#418 2-7 AC-2: DB-16 負の一時の値を置いた後の同じbatchの失敗は版・順・監査をすべて戻す", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    const channel = await folderChannel(s.deptA, "所属も維持");
    await insertFolderItem(a, channel);
    const before = await folderSnapshot(s.deptA);
    // 隣を更新する時点で一時の値の存在を確認し、その文で失敗させる。
    await env.DB.exec(
      "CREATE TRIGGER unit_test_418_fail_after_temporary_order AFTER UPDATE OF sort_order ON channel_folders WHEN NEW.sort_order > 0 AND EXISTS (SELECT 1 FROM channel_folders WHERE sort_order < 0) BEGIN SELECT RAISE(ABORT, '[UNIT_TEST_418] batch failure'); END",
    );
    const failed = await outcome(move(a, b));
    expect(failed.ok).toBe(false);
    if (failed.ok) throw new Error("同じbatchの失敗が取り消されていません");
    expect(folderErrorText(failed.error)).toContain(
      "[UNIT_TEST_418] batch failure",
    );
    expect(await folderSnapshot(s.deptA)).toEqual(before);
    expect(
      (await expectHealthyOrders(2)).map((row) => [
        row.id,
        row.sort_order,
        row.version,
      ]),
    ).toEqual([
      [a, 1, 1],
      [b, 2, 1],
    ]);
    expect(await folderAudits()).toEqual([]);
  });

  it("#418 2-7 AC-2: DB-16 Promise.allで並べ替えと作成を送っても順・版・監査が揃う", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    const [moved, created] = await Promise.all([
      move(a, b),
      createFolder(s.deptA, s.ownerA, `${FOLDER_TAG}C`),
    ]);
    expect(moved).not.toBeNull();
    expect(created).toMatchObject({
      name: `${FOLDER_TAG}C`,
      sortOrder: 3,
      version: 1,
    });
    if (created === null) throw new Error("作成した行がありません");
    expect(
      (await expectHealthyOrders(3)).map((row) => [
        row.id,
        row.sort_order,
        row.version,
      ]),
    ).toEqual([
      [b, 1, 2],
      [a, 2, 2],
      [created.id, 3, 1],
    ]);
    expect((await folderAudits()).map((row) => row.action).sort()).toEqual([
      "channel_folder.create",
      "channel_folder.move",
    ]);
  });

  it("#418 2-7 AC-2・AC-7: DB-16 Promise.allで並べ替えと隣の削除を送ると成功した順序に対応する結果だけが残る", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    const c = await insertFolder(s.deptA, s.ownerA, "C", 3);
    const [moved, deleted] = await Promise.all([
      outcome(move(a, b)),
      remove(b),
    ]);
    expect(deleted).toBe(true);
    const rows = await expectHealthyOrders(2);
    if (moved.ok) {
      expect(moved.value).not.toBeNull();
      expect(rows.map((row) => [row.id, row.sort_order, row.version])).toEqual([
        [a, 2, 2],
        [c, 3, 1],
      ]);
      expect((await folderAudits()).map((row) => row.action).sort()).toEqual([
        "channel_folder.delete",
        "channel_folder.move",
      ]);
    } else {
      expect(moved.error).toBeInstanceOf(ChannelFolderConflictError);
      expect(rows.map((row) => [row.id, row.sort_order, row.version])).toEqual([
        [a, 1, 1],
        [c, 3, 1],
      ]);
      expect((await folderAudits()).map((row) => row.action)).toEqual([
        "channel_folder.delete",
      ]);
    }
    expect(await folderItems()).toEqual([]);
  });

  it("#418 2-7 AC-2: DB-19 続けて三回作成すると1・2・3で、同じ範囲の同じ並びの値はDBが拒否する", async () => {
    for (const label of ["A", "B", "C"])
      expect(
        await createFolder(s.deptA, s.ownerA, `${FOLDER_TAG}${label}`),
      ).not.toBeNull();
    expect(
      (await expectHealthyOrders(3)).map((row) => [
        row.sort_order,
        row.version,
      ]),
    ).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
    ]);
    const before = await folderSnapshot(s.deptA);
    await expect(
      insertFolder(s.deptA, s.ownerA, "重なる順", 2),
    ).rejects.toThrow(/UNIQUE constraint failed/);
    expect(await folderSnapshot(s.deptA)).toEqual(before);
    expect(await folderAudits()).toHaveLength(3);
    await expect(
      insertFolder(s.deptB, s.ownerB, "別範囲なら同じ順", 2),
    ).resolves.toEqual(expect.any(String));
    await insertFolder(null, s.admin, "会社の順", 1);
    await expect(
      insertFolder(null, s.admin, "会社の重なる順", 1),
    ).rejects.toThrow(/UNIQUE constraint failed/);
  });

  it("#418 2-7 AC-2: DB-19 Promise.allによる同時の作成も三行の順は1・2・3で版と監査が揃う", async () => {
    const created = await Promise.all(
      ["A", "B", "C"].map((label) =>
        createFolder(s.deptA, s.ownerA, `${FOLDER_TAG}${label}`),
      ),
    );
    expect(created.every((row) => row !== null)).toBe(true);
    expect(
      (await expectHealthyOrders(3)).map((row) => [
        row.sort_order,
        row.version,
      ]),
    ).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
    ]);
    expect(new Set(created.map((row) => row?.id)).size).toBe(3);
    expect((await folderAudits()).map((row) => row.action)).toEqual([
      "channel_folder.create",
      "channel_folder.create",
      "channel_folder.create",
    ]);
  });

  it("#418 2-7 AC-9: DB-02 同じ名前をPromise.allで作ると一方だけ成功し、監査も一件", async () => {
    const results = await Promise.all([
      outcome(createFolder(s.deptA, s.ownerA, `${FOLDER_TAG}同じ名前`)),
      outcome(createFolder(s.deptA, s.ownerA, `${FOLDER_TAG}同じ名前`)),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const failed = results.find((result) => !result.ok);
    expect(failed?.ok).toBe(false);
    if (!failed || failed.ok) throw new Error("重複の拒否がありません");
    expect(failed.error).toBeInstanceOf(FolderNameTakenError);
    expect(
      (await expectHealthyOrders(1)).map((row) => [
        row.sort_order,
        row.version,
      ]),
    ).toEqual([[1, 1]]);
    expect(await folderAudits()).toHaveLength(1);
  });

  it("#418 2-7 AC-4: DB-20 移動済みのチャンネルを元のフォルダから出すと0行で監査を増やさない", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    const channel = await folderChannel(s.deptA, "移動済み");
    await insertFolderItem(a, channel);
    expect(await put(b, channel)).toBe(true);
    const before = await folderSnapshot(s.deptA);
    expect(
      await withFolders((r) =>
        r.removeChannel({
          folderId: a,
          channelId: channel,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ),
    ).toBe(false);
    expect(await folderSnapshot(s.deptA)).toEqual(before);
    expect(await folderItems()).toEqual([
      { channel_id: channel, folder_id: b },
    ]);
    expect(await folderAudits()).toHaveLength(1);
  });
});
