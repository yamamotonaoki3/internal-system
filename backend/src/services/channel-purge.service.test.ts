import { env } from "cloudflare:workers";
import { DrizzleQueryError } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { requestEnv } from "../../test/attachment-fixtures";
import type { ChannelPurgeRepository } from "../db/channel-purge.repository";
import { ChannelManageConflictError } from "../db/channel.repository";
import { AppError } from "../lib/app-error";
import {
  continueChannelPurge,
  createChannelPurgeService,
} from "./channel-purge.service";

const actor = {
  userId: "testuser_498_svc",
  traceId: "test_498_trace",
  reauthenticatedAt: new Date().toISOString(),
};
const ROOM = "01JTEST0000000000000000498";
const input = { version: 2, reason: "[UNIT_TEST]#498 削除理由" };
const archived = {
  purpose: "normal" as const,
  version: 2,
  deletedAt: "2026-12-10T03:00:00.000Z",
  purging: false,
};

function setup() {
  const authorize = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const repository = {
    findForPurge: vi
      .fn<ChannelPurgeRepository["findForPurge"]>()
      .mockResolvedValue(archived),
    isUserActive: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    markDeleting: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
  };
  return {
    repository,
    authorize,
    service: createChannelPurgeService(repository, () => ({ authorize })),
  };
}

it("#498 2-6 AC-7（AC-1）: 再認証は対象の確認より先で、権限は会社の範囲で確かめる", async () => {
  const { service, repository, authorize } = setup();
  await service.assertCanPurge(actor);
  expect(authorize).toHaveBeenCalledExactlyOnceWith(
    { userId: actor.userId },
    "perm.deleted.purge",
    { type: "company" },
  );
  await expect(
    service.purge({ ...actor, reauthenticatedAt: null }, ROOM, input),
  ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
  expect(repository.findForPurge).not.toHaveBeenCalled();
  expect(repository.markDeleting).not.toHaveBeenCalled();
});

it("#498 2-6 AC-7（AC-3）: 書き込み中に無効化されたときは権限・対象を再照会する前に拒否する", async () => {
  const { service, repository, authorize } = setup();
  repository.markDeleting.mockRejectedValueOnce(
    new ChannelManageConflictError(),
  );
  repository.isUserActive.mockResolvedValueOnce(false);
  await expect(service.purge(actor, ROOM, input)).rejects.toMatchObject({
    code: "UNAUTHENTICATED",
    userMessage: "ログインしてください",
  });
  expect(authorize).not.toHaveBeenCalled();
  expect(repository.findForPurge).toHaveBeenCalledTimes(1);
});

it("#498 2-6 AC-7（AC-3）: 書き込みが0行なら権限を先に読み直し、外されていたら拒否する", async () => {
  const { service, repository, authorize } = setup();
  repository.markDeleting.mockResolvedValueOnce(false);
  authorize.mockRejectedValueOnce(
    new AppError("FORBIDDEN", "この操作を行う権限がありません"),
  );
  await expect(service.purge(actor, ROOM, input)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(repository.findForPurge).toHaveBeenCalledTimes(1);
});

it("#498 2-6 AC-7（AC-3）: 書き込み中の版と状態の変化を読み直し、復元された理由を返す", async () => {
  const { service, repository } = setup();
  repository.findForPurge
    .mockResolvedValueOnce(archived)
    .mockResolvedValueOnce({ ...archived, version: 3, deletedAt: null });
  repository.markDeleting.mockRejectedValueOnce(
    new ChannelManageConflictError(),
  );
  await expect(service.purge(actor, ROOM, input)).rejects.toMatchObject({
    code: "CONFLICT",
    details: { reason: "restored" },
  });
});

it("#498 2-6 AC-7（AC-3）: 競合の理由を説明できない場合と予期しないエラーを伝える", async () => {
  const { service, repository, authorize } = setup();
  repository.markDeleting.mockResolvedValueOnce(false);
  await expect(service.purge(actor, ROOM, input)).rejects.toThrow(
    "原因が特定できません",
  );
  const fault = new Error("[UNIT_TEST]#498 DB 失敗");
  repository.markDeleting.mockRejectedValueOnce(fault);
  await expect(service.purge(actor, ROOM, input)).rejects.toBe(fault);
  expect(authorize).toHaveBeenCalledTimes(1);
});

it("#498 2-6 AC-7（AC-3）: 理由が特定できない競合では元のエラーを残す", async () => {
  const { service, repository } = setup();
  const conflict = new ChannelManageConflictError();
  repository.markDeleting.mockRejectedValueOnce(conflict);
  await expect(service.purge(actor, ROOM, input)).rejects.toMatchObject({
    message: expect.stringContaining("原因が特定できません"),
    cause: conflict,
  });
});

it("#498 2-6 AC-8（AC-2）: 確定後の再開処理を一度だけ予約し、失敗を部屋の ID で記録する", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const storageKey = "attachments/test_498_database_private_key";
  const body = "[UNIT_TEST]#498 ログに出さない本文";
  const query = "SELECT id FROM message_attachments WHERE storage_key = ?";
  const failure = new DrizzleQueryError(
    query,
    [storageKey, body],
    new Error(body),
  );
  const unavailable = new Proxy(env.DB, {
    get(target, property, receiver) {
      if (property === "prepare")
        return () => {
          throw failure;
        };
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const schedule = vi.fn<(result: Promise<void>) => void>();
  try {
    continueChannelPurge(requestEnv({ DB: unavailable }), ROOM, schedule);
    expect(schedule).toHaveBeenCalledTimes(1);
    const result = schedule.mock.calls[0]?.[0];
    if (result === undefined) throw new Error("続きが予約されていません");
    await expect(result).resolves.toBeUndefined();
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      expect.objectContaining({
        body: "channel-purge：裏の削除が途中で止まった",
        attributes: {
          roomId: ROOM,
          step: "lease",
          classification: "database",
          error: {
            name: failure.name,
            message:
              "データベースの処理に失敗した（SQL・パラメータは出力しない）",
          },
        },
      }),
      expect.objectContaining({
        body: "channel-purge：確定後の処理に失敗した",
        attributes: {
          roomId: ROOM,
          error: {
            name: "Error",
            message: "チャンネルの削除に失敗しました (lease, database)",
          },
        },
      }),
    ]);
    const output = log.mock.calls.flat().join("\n");
    expect(output).not.toContain(storageKey);
    expect(output).not.toContain(body);
    expect(output).not.toContain(query);
  } finally {
    log.mockRestore();
  }
});

it.each([
  [null, "NOT_FOUND", "チャンネルが見つかりません", {}],
  [
    { ...archived, purpose: "announcement" },
    "CONFLICT",
    "このチャンネルは削除できません",
    { reason: "not_purgeable" },
  ],
  [
    { ...archived, purging: true },
    "CONFLICT",
    "削除中です",
    { reason: "deleting" },
  ],
  [
    { ...archived, deletedAt: null },
    "CONFLICT",
    "アーカイブしていないチャンネルは削除できません",
    { reason: "not_archived" },
  ],
  [
    { ...archived, version: 3 },
    "CONFLICT",
    "ほかの人が先に変更しました。読み込み直してください",
    { reason: "version" },
  ],
] as const)(
  "#498 2-6 AC-7（AC-1）: %j の削除を拒否する",
  async (row, code, userMessage, details) => {
    const { service, repository } = setup();
    repository.findForPurge.mockResolvedValueOnce(row);
    await expect(service.purge(actor, ROOM, input)).rejects.toMatchObject({
      code,
      userMessage,
      details,
    });
    expect(repository.markDeleting).not.toHaveBeenCalled();
  },
);
