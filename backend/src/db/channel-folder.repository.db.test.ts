import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupFolderScenario,
  disableFolderUser,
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
  listFolders,
  seedFolderScenario,
  withFolders,
  type FolderScenario,
} from "../../test/channel-folder-fixtures";
import { decodeCursor } from "../lib/cursor";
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
      "DROP TRIGGER IF EXISTS unit_test_418_fail_folder_delete",
    );
  } finally {
    await cleanupFolderScenario();
  }
});

describe("#418 2-7: Repositoryの保存と見える範囲", () => {
  it("#418 2-7 AC-7: DB-09 所属を消した後のフォルダ削除の失敗は監査と所属も戻す", async () => {
    const folder = await insertFolder(s.deptA, s.ownerA, "削除の原子性");
    const channel = await folderChannel(s.deptA, "削除失敗でも残す", {
      members: [s.member],
    });
    await insertFolderItem(folder, channel);
    const before = await folderSnapshot(s.deptA);
    await env.DB.exec(
      "CREATE TRIGGER unit_test_418_fail_folder_delete BEFORE DELETE ON channel_folders WHEN OLD.name LIKE '[UNIT!_TEST!_418]DB%' ESCAPE '!' BEGIN SELECT RAISE(ABORT, '[UNIT_TEST_418] delete failure'); END",
    );
    const failure = await withFolders((r) =>
      r.delete({
        folderId: folder,
        actorId: s.ownerA,
        traceId: folderTrace(),
      }),
    ).then(
      () => {
        throw new Error("削除の失敗を検出できませんでした");
      },
      (error: unknown) => error,
    );
    expect(folderErrorText(failure)).toContain(
      "[UNIT_TEST_418] delete failure",
    );
    expect(await folderSnapshot(s.deptA)).toEqual(before);
  });
  it("#418 2-7 AC-9: DB-04 重複は名前の専用エラーで、名前も監査も変えない", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    await insertFolder(s.deptA, s.ownerA, "B", 2);
    const before = await folderSnapshot(s.deptA);
    await expect(
      withFolders((r) =>
        r.rename({
          folderId: a,
          name: `${FOLDER_TAG}B`,
          version: 1,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ),
    ).rejects.toBeInstanceOf(FolderNameTakenError);
    expect(await folderSnapshot(s.deptA)).toEqual(before);
  });

  it("#418 2-7 AC-9: DB-04 古い版は前提の専用エラーで、監査を残さない", async () => {
    const folder = await insertFolder(s.deptA, s.ownerA, "版");
    const before = await folderSnapshot(s.deptA);
    await expect(
      withFolders((r) =>
        r.rename({
          folderId: folder,
          name: `${FOLDER_TAG}変更`,
          version: 0,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ),
    ).rejects.toBeInstanceOf(ChannelFolderConflictError);
    expect(await folderSnapshot(s.deptA)).toEqual(before);
  });

  it("#418 2-7 AC-2: DB-05 名前順と異なる並びのフォルダを二人に同じ順で返す", async () => {
    const z = await insertFolder(s.deptA, s.ownerA, "Z", 2);
    const a = await insertFolder(s.deptA, s.ownerA, "A", 3);
    const m = await insertFolder(s.deptA, s.ownerA, "M", 1);
    for (const actor of [s.member, s.member2]) {
      const page = await listFolders(actor, s.deptA);
      expect(page.items.map((item) => item.id)).toEqual([m, z, a]);
      expect(page.items.map((item) => item.sortOrder)).toEqual([1, 2, 3]);
    }
  });

  it("#418 2-7 AC-3・AC-5: DB-06 通常の一覧は有効な参加と公開の範囲をSQLで絞り、フォルダ内を名前の比較キー順に返す", async () => {
    const folder = await insertFolder(s.deptA, s.ownerA, "可視性");
    const publicId = await folderChannel(s.deptA, "Z公開");
    const privateId = await folderChannel(s.deptA, "a参加中", {
      visibility: "private",
      members: [s.member],
    });
    const hidden = await folderChannel(s.deptA, "非参加", {
      visibility: "private",
      members: [s.member2, s.inactive],
    });
    const caseId = await folderChannel(s.deptA, "案件専用", {
      purpose: "case",
      visibility: "private",
      members: [s.member],
    });
    const archived = await folderChannel(s.deptA, "アーカイブ", {
      archived: true,
      members: [s.member],
    });
    // チャンネル名は全体で一意なので、他部署の同名はフォルダで用意する。
    const otherFolder = await insertFolder(s.deptB, s.admin, "可視性");
    const other = await folderChannel(s.deptB, "Z公開別部署");
    await insertFolderItem(otherFolder, other);
    const unfiled = await folderChannel(s.deptA, "フォルダなし");
    for (const channelId of [publicId, privateId, hidden, caseId, archived])
      await insertFolderItem(folder, channelId);
    const page = await listFolders(s.member, s.deptA);
    expect(page.items.map((item) => item.id)).toEqual([folder]);
    expect(page.items[0]?.channels).toEqual([
      {
        id: privateId,
        name: `${FOLDER_TAG}a参加中`,
        visibility: "private",
        purpose: "normal",
        joined: true,
      },
      {
        id: publicId,
        name: `${FOLDER_TAG}Z公開`,
        visibility: "public",
        purpose: "normal",
        joined: false,
      },
    ]);
    expect(page.unfiledChannels.map((item) => item.id)).toEqual([unfiled]);
    for (const id of [hidden, caseId, archived, other])
      expect(JSON.stringify(page)).not.toContain(id);
    // 参加の記録が残っていても、無効な本人には非公開を返さない。
    expect(
      JSON.stringify(await listFolders(s.inactive, s.deptA)),
    ).not.toContain(hidden);
  });

  it("#418 2-7 AC-6: DB-07 空と、見えないチャンネルだけのフォルダを両方返す", async () => {
    const empty = await insertFolder(s.deptA, s.ownerA, "空");
    const hidden = await insertFolder(s.deptA, s.ownerA, "見えないだけ", 2);
    const channel = await folderChannel(s.deptA, "非公開だけ", {
      visibility: "private",
      members: [s.member2],
    });
    await insertFolderItem(hidden, channel);
    const page = await listFolders(s.member, s.deptA);
    expect(
      page.items.map((item) => ({ id: item.id, channels: item.channels })),
    ).toEqual([
      { id: empty, channels: [] },
      { id: hidden, channels: [] },
    ]);
  });

  it("#418 2-7 AC-4: DB-08 別のフォルダへ入れると移動先に一行だけ残る", async () => {
    const a = await insertFolder(s.deptA, s.ownerA, "A");
    const b = await insertFolder(s.deptA, s.ownerA, "B", 2);
    const channel = await folderChannel(s.deptA, "移動");
    await insertFolderItem(a, channel);
    expect(
      await withFolders((r) =>
        r.putChannel({
          folderId: b,
          channelId: channel,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ),
    ).toBe(true);
    expect(await folderItems()).toEqual([
      { channel_id: channel, folder_id: b },
    ]);
    expect((await folderAudits()).map((row) => row.action)).toEqual([
      "channel_folder.channel_put",
    ]);
  });

  it("#418 2-7 AC-7: DB-09 削除はフォルダ・中の行・監査を一緒に確定しチャンネルと参加を残す", async () => {
    const folder = await insertFolder(s.deptA, s.ownerA, "削除");
    const channel = await folderChannel(s.deptA, "残す", {
      members: [s.member],
    });
    await insertFolderItem(folder, channel);
    expect(
      await withFolders((r) =>
        r.delete({
          folderId: folder,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ),
    ).toBe(true);
    expect(await folderRows(s.deptA)).toEqual([]);
    expect(await folderItems()).toEqual([]);
    expect(
      (await folderAudits()).map((row) => ({
        action: row.action,
        target_id: row.target_id,
      })),
    ).toEqual([{ action: "channel_folder.delete", target_id: folder }]);
    expect(
      await env.DB.prepare("SELECT room_id FROM channels WHERE room_id = ?")
        .bind(channel)
        .first(),
    ).toEqual({ room_id: channel });
    expect(
      (
        await env.DB.prepare(
          "SELECT user_id FROM channel_members WHERE channel_id = ?",
        )
          .bind(channel)
          .all()
      ).results,
    ).toEqual([{ user_id: s.member }]);
    expect(
      (await listFolders(s.member, s.deptA)).unfiledChannels.map(
        (item) => item.id,
      ),
    ).toEqual([channel]);
  });

  it("#418 2-7 AC-1・AC-7: DB-09 無効になった操作者の削除は0行で監査も残さない", async () => {
    const folder = await insertFolder(s.deptA, s.ownerA, "拒否");
    const channel = await folderChannel(s.deptA, "維持");
    await insertFolderItem(folder, channel);
    await disableFolderUser(s.ownerA);
    const before = await folderSnapshot(s.deptA);
    expect(
      await withFolders((r) =>
        r.delete({
          folderId: folder,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ),
    ).toBe(false);
    expect(await folderSnapshot(s.deptA)).toEqual(before);
  });

  it("#418 2-7 AC-3: DB-12 アーカイブ中は隠すが所属を残し、復元すると同じフォルダへ戻る", async () => {
    const folder = await insertFolder(s.deptA, s.ownerA, "復元");
    const channel = await folderChannel(s.deptA, "復元する");
    await insertFolderItem(folder, channel);
    await env.DB.prepare("UPDATE channels SET deleted_at = ? WHERE room_id = ?")
      .bind("2026-12-03T00:00:00.000Z", channel)
      .run();
    expect((await listFolders(s.member, s.deptA)).items[0]?.channels).toEqual(
      [],
    );
    expect(await folderItems()).toEqual([
      { channel_id: channel, folder_id: folder },
    ]);
    await env.DB.prepare(
      "UPDATE channels SET deleted_at = NULL WHERE room_id = ?",
    )
      .bind(channel)
      .run();
    expect(
      (await listFolders(s.member, s.deptA)).items[0]?.channels.map(
        (item) => item.id,
      ),
    ).toEqual([channel]);
  });

  it("#418 2-7 AC-2・AC-5: DB-18 21件を20件と1件に分け、フォルダなしは最初のページだけに返す", async () => {
    const ids: string[] = [];
    for (let i = 1; i <= 21; i += 1)
      ids.push(await insertFolder(s.deptA, s.ownerA, `ページ${i}`, i));
    const channel = await folderChannel(s.deptA, "未分類");
    const first = await listFolders(s.member, s.deptA);
    expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 20));
    expect(first.unfiledChannels.map((item) => item.id)).toEqual([channel]);
    expect(first.nextCursor).toEqual(expect.any(String));
    if (first.nextCursor === null)
      throw new Error("続きのカーソルがありません");
    const cursor = decodeCursor(first.nextCursor);
    expect(cursor).toEqual({ v: `${s.deptA}:0000000020`, id: ids[19] });
    const second = await listFolders(s.member, s.deptA, "normal", cursor);
    expect(second.items.map((item) => item.id)).toEqual([ids[20]]);
    expect(second.unfiledChannels).toEqual([]);
    expect(second.nextCursor).toBeNull();
  });

  it("#418 2-7 AC-1: DB-21 お知らせ専用を入れる文は0行で監査も残らない", async () => {
    const folder = await insertFolder(s.deptA, s.ownerA, "お知らせ不可");
    const channel = await folderChannel(s.deptA, "お知らせ", {
      purpose: "announcement",
    });
    const before = await folderSnapshot(s.deptA);
    expect(
      await withFolders((r) =>
        r.putChannel({
          folderId: folder,
          channelId: channel,
          actorId: s.ownerA,
          traceId: folderTrace(),
        }),
      ),
    ).toBe(false);
    expect(await folderSnapshot(s.deptA)).toEqual(before);
  });
});
