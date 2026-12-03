// 設計書の「既知の制約だけを変換し、未知のDB障害を同じ例外で伝える」を確かめる。
// SQLの実行境界だけを差し替え、Repositoryの分類は実物を通す。
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChannelFolderConflictError,
  createChannelFolderRepository,
  FolderNameTakenError,
} from "./channel-folder.repository";
import { withDatabase } from "./database";

function failedCreate(error: Error) {
  return withDatabase(env, (db) => {
    vi.spyOn(db, "batch").mockRejectedValueOnce(error);
    return createChannelFolderRepository(db).create({
      id: "01J418FXDR0000000000000000",
      departmentId: "01J418DEPT0000000000000000",
      name: "[UNIT_TEST_418]DB障害の分類",
      actorId: "01J418USER0000000000000000",
      traceId: "unit-test-418-db-error-classification",
    });
  });
}

afterEach(() => vi.restoreAllMocks());

describe("#418 2-7: Repositoryの制約違反の分類", () => {
  it("#418 2-7 AC-9: 変異 S037 制約名の末尾の空白を除いて名前重複の409に分類する", async () => {
    const cause = new Error(
      "D1_ERROR: UNIQUE constraint failed: channel_folders.scope_key, channel_folders.name_key  : SQLITE_CONSTRAINT",
    );
    const error = new Error("[UNIT_TEST_418]DBの実行失敗", { cause });
    await expect(failedCreate(error)).rejects.toBeInstanceOf(
      FolderNameTakenError,
    );
  });

  it("#418 2-7 AC-2: 変異 S048・S051・S052・S054・S055 並びの一意制約違反を再試行できる専用の競合へ変える", async () => {
    const cause = new Error(
      "D1_ERROR: UNIQUE constraint failed: channel_folders.scope_key, channel_folders.sort_order: SQLITE_CONSTRAINT",
    );
    const error = new Error("[UNIT_TEST_418]DBの実行失敗", { cause });
    await expect(failedCreate(error)).rejects.toBeInstanceOf(
      ChannelFolderConflictError,
    );
  });

  it.each([
    {
      mutants: "S040・S042・S044・S049・S053・S054",
      label: "別の一意制約",
      message: "UNIQUE constraint failed: channel_folders.id",
    },
    {
      mutants: "S044・S045・S047",
      label: "別の必須列",
      message: "NOT NULL constraint failed: channel_folders.name",
    },
    {
      mutants: "S045・S046",
      label: "版の必須制約と異なる種類",
      message: "UNIQUE constraint failed: channel_folders.version",
    },
    {
      mutants: "S040・S041",
      label: "名前の一意制約と異なる種類",
      message:
        "NOT NULL constraint failed: channel_folders.scope_key, channel_folders.name_key",
    },
    {
      mutants: "S049・S050",
      label: "並びの一意制約と異なる種類",
      message:
        "NOT NULL constraint failed: channel_folders.scope_key, channel_folders.sort_order",
    },
  ])(
    "#418 2-7 AC-1: 変異 $mutants $labelを利用者の競合と誤認せず同じ例外で伝える",
    async ({ message }) => {
      const error = new Error("[UNIT_TEST_418]未知の制約", {
        cause: new Error(message),
      });
      await expect(failedCreate(error)).rejects.toBe(error);
    },
  );

  it("#418 2-7 AC-1: 変異 S033・S035 原因が循環する未知のDB障害でも処理を打ち切り元の例外を伝える", async () => {
    const error = new Error("[UNIT_TEST_418]循環する未知のDB障害");
    let reads = 0;
    Object.defineProperty(error, "cause", {
      get() {
        reads += 1;
        // 変異で上限が消えてもテストの実行自体が停止不能にならないようにする。
        if (reads > 64)
          throw new Error("[UNIT_TEST_418]原因の循環を打ち切れませんでした");
        return error;
      },
    });
    await expect(failedCreate(error)).rejects.toBe(error);
  });

  it.each([0, 1, 4])(
    "#418 2-7 AC-9: 変異 S034 探索上限内で原因を%d回包んだ名前重複を専用エラーへ分類する",
    async (wrappers) => {
      let error = new Error(
        "UNIQUE constraint failed: channel_folders.scope_key, channel_folders.name_key",
      );
      for (let i = 0; i < wrappers; i += 1)
        error = new Error(`[UNIT_TEST_418]深い原因${i}`, { cause: error });
      await expect(failedCreate(error)).rejects.toBeInstanceOf(
        FolderNameTakenError,
      );
    },
  );

  it("#418 2-7 AC-9: 変異 S034 探索上限を超える8回の包み込みでは元の例外をそのまま伝える", async () => {
    let error = new Error(
      "UNIQUE constraint failed: channel_folders.scope_key, channel_folders.name_key",
    );
    for (let i = 0; i < 8; i += 1)
      error = new Error(`[UNIT_TEST_418]深い原因${i}`, { cause: error });
    await expect(failedCreate(error)).rejects.toBe(error);
  });
});
