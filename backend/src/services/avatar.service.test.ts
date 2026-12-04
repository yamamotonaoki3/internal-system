import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vitest";
import { buildPng } from "../../test/attachment-files";
import { bucket, failingDeleteBucket } from "../../test/attachment-fixtures";
import {
  insertUser,
  insertDepartment,
  cleanupRoleTestData,
} from "../../test/role-fixtures";
import { withAvatars } from "../db/avatar.repository";
import { AppError } from "../lib/app-error";
import { createAvatarService, avatarCleanupJob } from "./avatar.service";

const ACTOR = {
  userId: "01JTESTAVATAR0000000000001",
  traceId: "unit-avatar-141",
  reauthenticatedAt: "2026-12-04T00:00:00.000Z",
};
const NOW = new Date(ACTOR.reauthenticatedAt);
const OLD = "avatars/01JTESTAVATAR0000000000002";
const NEXT = "avatars/01JTESTAVATAR0000000000003";

function shortPages(real: R2Bucket): R2Bucket {
  return new Proxy(real, {
    get(target, property, receiver) {
      if (property === "list")
        return (options: R2ListOptions) =>
          target.list({ ...options, limit: 2 });
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function fixture() {
  let current: string | null = OLD;
  const files = new Set([OLD]);
  const storage = {
    put: vi.fn(async (key: string) => {
      files.add(key);
    }),
    delete: vi.fn(async (key: string) => {
      files.delete(key);
    }),
    get: vi.fn(async () => null),
  };
  const repository = {
    findOwnAvatarKey: vi.fn(async () => current),
    findActiveAvatarKey: vi.fn(async () => current),
    replaceAvatarKey: vi.fn(
      async ({
        expected,
        next,
      }: {
        expected: string | null;
        next: string | null;
      }) => {
        if (expected !== current) return false;
        current = next;
        return true;
      },
    ),
    recordCleanupFailure: vi.fn(async () => {}),
    reserveUpload: vi.fn<(key: string, readyAt: string) => Promise<void>>(
      async () => {},
    ),
    expireUnreferencedUpload: vi.fn(
      async (userId: string, key: string) =>
        userId === ACTOR.userId && key !== current,
    ),
    clearCleanupTarget: vi.fn<(key: string) => Promise<void>>(async () => {}),
  };
  const authorize = vi.fn(async () => {});
  const service = createAvatarService(repository, storage, {
    authorize,
    now: () => NOW,
  });
  return {
    service,
    repository,
    storage,
    authorize,
    files,
    current: () => current,
  };
}

async function uploadOf() {
  const png = await buildPng();
  return {
    contentLength: String(png.length),
    body: new Response(new Uint8Array(png)).body,
  };
}

function barrier() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { reached, release };
}

afterEach(() => vi.restoreAllMocks());

it.each([
  ["upload", "perm.profile.edit.own"],
  ["remove", "perm.profile.edit.own"],
  ["download", "perm.employee.view"],
] as const)(
  "#141 AC-5: %s の認可を拒否したら保存先や画像の参照先に触れない",
  async (operation, permission) => {
    const { service, repository, storage, authorize } = fixture();
    const forbidden = new AppError("FORBIDDEN", "試験用の権限拒否");
    authorize.mockRejectedValueOnce(forbidden);
    const run = {
      upload: () =>
        service.upload(ACTOR, { contentLength: undefined, body: null }),
      remove: () => service.remove(ACTOR),
      download: () => service.download(ACTOR, ACTOR.userId),
    };
    await expect(run[operation]()).rejects.toBe(forbidden);
    expect(authorize).toHaveBeenCalledWith(
      { userId: ACTOR.userId },
      permission,
      { type: "company" },
    );
    expect(repository.findOwnAvatarKey).not.toHaveBeenCalled();
    expect(repository.findActiveAvatarKey).not.toHaveBeenCalled();
    expect(repository.replaceAvatarKey).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(storage.get).not.toHaveBeenCalled();
  },
);

it("#141 AC-1・AC-4: 初回の設定には削除対象がなく、独立した画像キーを発行する", async () => {
  const { service, repository, storage } = fixture();
  repository.findOwnAvatarKey.mockResolvedValueOnce(null);
  repository.replaceAvatarKey.mockResolvedValueOnce(true);
  const { avatarVersion } = await service.upload(ACTOR, await uploadOf());
  expect(avatarVersion).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  expect(storage.put.mock.calls[0]?.[0]).toBe(`avatars/${avatarVersion}`);
  expect(storage.delete).not.toHaveBeenCalled();
});

it("#141 AC-5: 参照先が無ければ R2 へ問い合わせず 404 にする", async () => {
  const { service, repository, storage } = fixture();
  repository.findActiveAvatarKey.mockResolvedValueOnce(null);
  await expect(service.download(ACTOR, ACTOR.userId)).rejects.toMatchObject({
    code: "NOT_FOUND",
    userMessage: "アバター画像が見つかりません",
  });
  expect(storage.get).not.toHaveBeenCalled();
});

it("#141 AC-3・U-6: 削除予定の記録に失敗したら参照と保存物を維持する", async () => {
  const { service, repository, storage, current, files } = fixture();
  const failure = new Error("unit cleanup scheduling failure");
  repository.replaceAvatarKey.mockRejectedValueOnce(failure);
  await expect(service.remove(ACTOR)).rejects.toBe(failure);
  expect(current()).toBe(OLD);
  expect(files.has(OLD)).toBe(true);
  expect(storage.delete).not.toHaveBeenCalled();
});

it("#141 AC-3・U-6: 再試行時刻を更新できなくても削除予定を解除せず記録する", async () => {
  const { service, repository, storage, current } = fixture();
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  storage.delete.mockRejectedValueOnce(new Error(`unit object failure ${OLD}`));
  repository.recordCleanupFailure.mockRejectedValueOnce(
    new Error(`unit database failure ${OLD}`),
  );
  await expect(service.remove(ACTOR)).resolves.toBeUndefined();
  expect(current()).toBeNull();
  expect(repository.clearCleanupTarget).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledTimes(2);
  const logs = JSON.stringify(error.mock.calls);
  expect(logs).toContain("アバター画像の保存物を削除できませんでした");
  expect(logs).toContain("アバター画像の削除再試行を記録できませんでした");
  expect(logs).not.toContain(OLD);
});

it("#141 AC-1・U-6: 保存前に復旧用の行を用意し、用意できなければ保存しない", async () => {
  const { service, repository, storage, current } = fixture();
  const failure = new Error("unit upload reservation failure");
  repository.reserveUpload.mockRejectedValueOnce(failure);
  await expect(service.upload(ACTOR, await uploadOf())).rejects.toBe(failure);
  expect(current()).toBe(OLD);
  expect(storage.put).not.toHaveBeenCalled();
  expect(storage.delete).not.toHaveBeenCalled();
});

it("#141 AC-1・U-6: D1 の確定後に失敗が返っても参照中の画像は消さない", async () => {
  const { service, repository, storage, current, files } = fixture();
  const failure = new Error("unit response lost after commit");
  const commit = repository.replaceAvatarKey.getMockImplementation();
  if (commit === undefined) throw new Error("試験用の更新処理がありません");
  repository.replaceAvatarKey.mockImplementationOnce(async (change) => {
    await commit(change);
    throw failure;
  });
  await expect(service.upload(ACTOR, await uploadOf())).rejects.toBe(failure);
  const key = storage.put.mock.calls[0]?.[0];
  expect(current()).toBe(key);
  expect([...files]).toEqual([OLD, key]);
  expect(storage.delete).not.toHaveBeenCalled();
  expect(repository.expireUnreferencedUpload).toHaveBeenCalledWith(
    ACTOR.userId,
    key,
  );
});

it("#141 AC-1・U-6: 確定を読み直せなければ候補を削除せず再試行の行を維持する", async () => {
  const { service, repository, storage } = fixture();
  const failure = new Error("unit database unavailable");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  repository.expireUnreferencedUpload.mockRejectedValueOnce(failure);
  repository.replaceAvatarKey.mockRejectedValueOnce(failure);
  await expect(service.upload(ACTOR, await uploadOf())).rejects.toBe(failure);
  expect(repository.reserveUpload).toHaveBeenCalledWith(
    storage.put.mock.calls[0]?.[0],
    expect.any(String),
  );
  expect(storage.delete).not.toHaveBeenCalled();
  expect(repository.clearCleanupTarget).not.toHaveBeenCalled();
  const log = JSON.stringify(error.mock.calls);
  expect(log).toContain("アバター画像の更新結果を確認できませんでした");
  expect(log).toContain(ACTOR.traceId);
  expect(log).not.toContain(storage.put.mock.calls[0]?.[0]);
});

it("#141 AC-3・U-6: R2 の削除が完了するまで削除予定の行を消さない", async () => {
  const { service, repository, storage, current } = fixture();
  const reached = barrier();
  const resume = barrier();
  storage.delete.mockImplementationOnce(async () => {
    reached.release();
    await resume.reached;
  });
  const removal = service.remove(ACTOR);
  await reached.reached;
  try {
    expect(current()).toBeNull();
    expect(repository.clearCleanupTarget).not.toHaveBeenCalled();
  } finally {
    resume.release();
    await removal;
  }
  expect(repository.clearCleanupTarget).toHaveBeenCalledWith(OLD);
});

it("#141 AC-1・U-6: R2 の保存結果が分からないときは予約を残して実体を定期処理に委ねる", async () => {
  const { service, repository, storage, files, current } = fixture();
  const failure = new Error("unit lost object storage response");
  storage.put.mockImplementationOnce(async (key) => {
    expect(repository.reserveUpload).toHaveBeenCalledWith(
      key,
      "2026-12-05T00:00:00.000Z",
    );
    files.add(key);
    throw failure;
  });
  await expect(service.upload(ACTOR, await uploadOf())).rejects.toBe(failure);
  const key = storage.put.mock.calls[0]?.[0];
  expect(repository.replaceAvatarKey).not.toHaveBeenCalled();
  expect(repository.clearCleanupTarget).not.toHaveBeenCalled();
  expect(storage.delete).not.toHaveBeenCalled();
  expect(current()).toBe(OLD);
  expect([...files]).toEqual([OLD, key]);
});

it("#141 AC-1: D1の更新失敗では新しい実体を消して元のエラーを伝える", async () => {
  const { service, repository, storage, files } = fixture();
  const failure = new Error("unit database unavailable");
  repository.replaceAvatarKey.mockRejectedValueOnce(failure);
  await expect(service.upload(ACTOR, await uploadOf())).rejects.toBe(failure);
  expect(storage.delete).toHaveBeenCalledWith(storage.put.mock.calls[0]?.[0]);
  expect([...files]).toEqual([OLD]);
});

it.each(["upload", "remove"] as const)(
  "#141 AC-3・U-6: %s の後始末に失敗した実体を再試行の表に記録する",
  async (operation) => {
    const { service, repository, storage } = fixture();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    storage.delete.mockRejectedValueOnce(new Error(`unit error ${OLD}`));
    if (operation === "upload") {
      await expect(service.upload(ACTOR, await uploadOf())).resolves.toEqual({
        avatarVersion: expect.any(String),
      });
    } else {
      await expect(service.remove(ACTOR)).resolves.toBeUndefined();
    }
    expect(repository.recordCleanupFailure).toHaveBeenCalledWith(
      OLD,
      NOW.toISOString(),
    );
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain(OLD);
  },
);

it("#141 AC-1・U-6: 競合側の実体も消せなかった場合は409のまま再試行を記録する", async () => {
  const { service, repository, storage } = fixture();
  vi.spyOn(console, "error").mockImplementation(() => {});
  repository.replaceAvatarKey.mockResolvedValueOnce(false);
  storage.delete.mockRejectedValueOnce(
    new Error("unit object storage unavailable"),
  );
  await expect(service.upload(ACTOR, await uploadOf())).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(repository.recordCleanupFailure).toHaveBeenCalledWith(
    storage.put.mock.calls[0]?.[0],
    NOW.toISOString(),
  );
});

it.each([
  ["upload", "upload"],
  ["upload", "remove"],
  ["remove", "upload"],
  ["remove", "remove"],
] as const)(
  "#141 AC-1・AC-3: 同じ旧キーを読んだ %s と %s では後から確定する操作だけが競合になる",
  async (first, second) => {
    const { service, repository, storage, files, current } = fixture();
    const read = barrier();
    const write = barrier();
    repository.findOwnAvatarKey.mockImplementationOnce(async () => {
      const snapshot = current();
      read.release();
      await write.reached;
      return snapshot;
    });
    const [one, two] = await Promise.all([uploadOf(), uploadOf()]);
    const run = (operation: "upload" | "remove", input: typeof one) =>
      operation === "upload"
        ? service.upload(ACTOR, input)
        : service.remove(ACTOR);
    const losing = run(second, two);
    const conflict = expect(losing).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    });
    await read.reached;
    try {
      await run(first, one);
    } finally {
      write.release();
    }
    await conflict;
    const winner = current();
    if (first === "upload") {
      expect(winner).toMatch(/^avatars\//);
      expect(winner).not.toBe(OLD);
      expect([...files]).toEqual([winner]);
      expect(storage.delete).not.toHaveBeenCalledWith(winner);
    } else {
      expect(winner).toBeNull();
      expect([...files]).toEqual([]);
    }
    expect(
      storage.delete.mock.calls.filter(([key]) => key === OLD),
    ).toHaveLength(1);
    if (second === "upload")
      expect(storage.delete).toHaveBeenCalledWith(
        storage.put.mock.calls[0]?.[0],
      );
  },
);

it("#141 AC-3・U-6: Cron は失敗時刻と回数を更新し、復旧後に古い実体と行を消す", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { ATTACHMENTS } = env;
  const { run } = avatarCleanupJob();
  const before = "2026-01-01T00:00:00.000Z";
  const dept = await insertDepartment("アバター再試行試験");
  const user = await insertUser("testuser_avatar_retry", dept);
  const stored = await buildPng();
  const readRow = () =>
    env.DB.prepare(
      "SELECT purge_failed_at, attempts FROM avatar_cleanup_queue WHERE storage_key = ?",
    )
      .bind(OLD)
      .first<{ purge_failed_at: string; attempts: number }>();
  try {
    await env.DB.prepare("UPDATE users SET avatar_key = ? WHERE id = ?")
      .bind(NEXT, user)
      .run();
    await ATTACHMENTS.put(OLD, stored);
    await ATTACHMENTS.put(NEXT, stored);
    await env.DB.prepare(
      "INSERT INTO avatar_cleanup_queue (storage_key, ready_at, purge_failed_at, attempts) VALUES (?, ?, ?, 1)",
    )
      .bind(OLD, before, before)
      .run();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    await run({ ...env, ATTACHMENTS: failingDeleteBucket(bucket()) });
    expect(await readRow()).toEqual({
      attempts: 2,
      purge_failed_at: NOW.toISOString(),
    });
    expect(await ATTACHMENTS.head(OLD)).not.toBeNull();
    expect(JSON.stringify(error.mock.calls)).not.toContain(OLD);
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    await run(env);
    expect(await readRow()).toBeNull();
    expect(await ATTACHMENTS.head(OLD)).toBeNull();
    expect(await ATTACHMENTS.head(NEXT)).not.toBeNull();
  } finally {
    vi.useRealTimers();
    await env.DB.prepare(
      "DELETE FROM avatar_cleanup_queue WHERE storage_key = ?",
    )
      .bind(OLD)
      .run();
    await ATTACHMENTS.delete([OLD, NEXT]);
    await cleanupRoleTestData();
  }
});

it("#141 AC-3・U-6: 予約の削除より後に R2 の書き込みが完了しても、次回の Cron で回収する", async () => {
  const real = bucket();
  const userId = await insertUser(
    "testuser_avatar_late_write",
    await insertDepartment("アバターの遅延書き込み試験"),
  );
  const pendingPut = barrier();
  const finishPut = barrier();
  const { run } = avatarCleanupJob();
  const start = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const afterDeadline = new Date(Date.now() + 60_000);
  let candidate: string | undefined;
  const reservation = (key: string) =>
    env.DB.prepare(
      "SELECT storage_key FROM avatar_cleanup_queue WHERE storage_key = ?",
    )
      .bind(key)
      .first<string>("storage_key");
  try {
    await env.DB.prepare("UPDATE users SET avatar_key = ? WHERE id = ?")
      .bind(OLD, userId)
      .run();
    await real.put(OLD, await buildPng());
    await real.put(NEXT, await buildPng());
    const input = await uploadOf();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    await withAvatars(env, async (repository) => {
      await repository.reserveUpload(NEXT, "9999-01-01T00:00:00.000Z");
      const service = createAvatarService(
        repository,
        {
          async put(key, bytes, options) {
            candidate = key;
            pendingPut.release();
            await finishPut.reached;
            await real.put(key, bytes, options);
          },
          get: real.get.bind(real),
          delete: real.delete.bind(real),
        },
        { authorize: vi.fn(async () => {}) },
      );
      const outcome = expect(
        service.upload({ ...ACTOR, userId }, input),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      try {
        await pendingPut.reached;
        if (!candidate) throw new Error("保存候補のキーがありません");
        expect(await reservation(candidate)).toBe(candidate);
        vi.setSystemTime(afterDeadline);
        await run(env);
        expect(await reservation(candidate)).toBeNull();
        expect(await real.head(candidate)).toBeNull();
      } finally {
        finishPut.release();
        await outcome;
      }
      if (!candidate) throw new Error("保存候補のキーがありません");
      expect(await real.head(candidate)).not.toBeNull();
      await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
        .bind(userId)
        .run();
      await run(env);
      expect(await real.head(candidate)).toBeNull();
      expect(await repository.findOwnAvatarKey(userId)).toBe(OLD);
      expect(await real.head(OLD)).not.toBeNull();
      expect(await real.head(NEXT)).not.toBeNull();
      expect(await reservation(NEXT)).toBe(NEXT);
    });
  } finally {
    vi.useRealTimers();
    await env.DB.prepare(
      "DELETE FROM avatar_cleanup_queue WHERE storage_key IN (?, ?)",
    )
      .bind(NEXT, candidate ?? "")
      .run();
    await real.delete(candidate ? [OLD, NEXT, candidate] : [OLD, NEXT]);
    await cleanupRoleTestData();
  }
});

it("#141 AC-3・U-6: 次回の照合は続きから始め、アバター以外の保存物は残す", async () => {
  const real = bucket();
  const { run } = avatarCleanupJob();
  const later = "avatars/01JTESTAVATAR0000000000004";
  const attachment = "attachments/01JTESTAVATAR0000000000005";
  const afterSweepStart = [
    "avatars/7ZZZZZZZZZZZZZZZZZZZZZZZZ0",
    "avatars/7ZZZZZZZZZZZZZZZZZZZZZZZZ1",
  ];
  try {
    const png = await buildPng();
    for (const key of [OLD, NEXT, later, attachment]) await real.put(key, png);
    const paginated = { ...env, ATTACHMENTS: shortPages(real) };
    await run(paginated);
    expect(await real.head(OLD)).toBeNull();
    expect(await real.head(NEXT)).toBeNull();
    expect(await real.head(later)).not.toBeNull();
    // 先頭側に遅い保存が届き、末尾側に次の周期の実体が増える。
    await real.put(OLD, png);
    for (const key of afterSweepStart) await real.put(key, png);
    await run(paginated);
    expect(await real.head(later)).toBeNull();
    expect(await real.head(OLD)).not.toBeNull();
    for (const key of afterSweepStart)
      expect(await real.head(key)).not.toBeNull();
    await run(paginated);
    expect(await real.head(OLD)).toBeNull();
    expect(await real.head(attachment)).not.toBeNull();
  } finally {
    await real.delete([
      OLD,
      NEXT,
      later,
      attachment,
      "maintenance/avatar-cleanup-cursor",
      ...afterSweepStart,
    ]);
  }
});
