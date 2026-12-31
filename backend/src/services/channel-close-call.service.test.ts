// #501 PR-B2 AC-3・AC-4：アーカイブ前の呼びかけの Service（channel-composer.service.ts の setCloseCall）の分岐と時刻の受け渡し、
// 一覧の Service（message.service.ts の list・listReplies）が時計の値を一覧の Repository に渡すこと（計画 第4版 第4.2節 C-S1〜C-S3）。
// 呼びかけの Repository は偽物（vi.fn）にし、管理の Service は本体（createChannelManageService）に、偽物のチャンネルの Repository と
// 偽物の authorizer だけを渡す（3回目の軽微1：401 を先にする順・読み取りの回数・拒否の監査の経路を偽物で決めない）。
// 期待値の根拠：
//   計画 第4版 2.8 の表（開始・延長：行あり { calling: true }、行なし → 読み直し 401 → 404 → 403 → 409 → 停止済みなら { calling: false }、違えば 409 CONFLICT）
//   計画 第4版 2.9（authorize の回数：入口の 403 は計1回・隠す 404 は0回、入口を通って0行の後の 403 は計2回・隠す 404 は計1回）
//   既存の文言（services/channel-manage.service.ts 62〜74行、lib/channel-rules.ts 118行、lib/authorization.ts 58行）は、試験の側に文字列で持つ
//   本人の決定（30秒）・計画 2.3（10分）：期限 now + 30,000、下限 now − 600,000（Service が now を1回だけ読む）
//   Skill「error-api」（エラーを受け止めない。成功に見える値を返さない）
//   計画 2.7・C-S3：本番の一覧は時計（now().getTime()）を第5引数で明示して渡す。closeCall が真のときだけ項目を足す
// 実装が前提とする約束（実装前。報告に一覧を書いた）：
//   createChannelComposerService(repository, { manage, now })
//     repository：{ startCloseCall(input): Promise<boolean>, stopCloseCall(input): Promise<boolean>,
//                   isCloseCallStopped({ channelId, actorId, waitId }): Promise<boolean> }
//   .setCloseCall(actor: { userId, traceId }, channelId, { waitId, active }): Promise<{ calling: boolean }>
//   開始の入力 { channelId, actorId, waitId, traceId, expiresAtMs, staleBeforeMs }、停止の入力 { channelId, actorId, waitId, traceId, nowMs, staleBeforeMs }
// データは架空（testuser_501ccs_、[UNIT_TEST]、@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeAuthorizer } from "../../test/dm-fixtures";
import {
  cleanupThreadScenario,
  createThreadWorld,
  seedParent,
  ZERO,
} from "../../test/thread-fixtures";
import type { ChannelRepository } from "../db/channel.repository";
import { withMessages, type MessageRepository } from "../db/message.repository";
import { AppError } from "../lib/app-error";
import { createChannelComposerService } from "./channel-composer.service";
import { createChannelManageService } from "./channel-manage.service";
import { createMessageService } from "./message.service";

const ROOM = "01JTESTCCSROOM000000000001";
const ACTOR = "01JTESTCCSUSER000000000001";
const DEPT = "01JTESTCCSDEPT000000000001";
const WAIT = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const NOW = 1_798_000_000_123;
const ARCHIVED_AT = "2026-11-15T00:00:00.000Z";
const ACTOR_INFO = { userId: ACTOR, traceId: "unit-auth-501-close-call" };

/** 文言（計画 2.8 の表と既存の文言。本番の定数から作らない） */
const MESSAGES = {
  unauthenticated: "ログインしてください",
  notFound: "チャンネルが見つかりません",
  forbidden: "この操作を行う権限がありません",
  alreadyProcessed: "この項目はすでに処理されています",
  archiveNotAllowed: "このチャンネルはアーカイブできません",
  deleting: "削除中です",
  retryConflict: "ほかの操作と重なりました。もう一度お試しください",
} as const;

type ManageRow = {
  roomId: string;
  name: string;
  description: string;
  visibility: "public" | "private";
  departmentId: string | null;
  purpose:
    "normal" | "department" | "announcement" | "company_general" | "case";
  deletedAt: string | null;
  version: number;
  purging: boolean;
  isMember: boolean;
  openArchiveEventId: string | null;
};

/** 既定：部署の公開の通常のチャンネル、未アーカイブ、削除中でない、操作者は参加者 */
const row = (overrides: Partial<ManageRow> = {}): ManageRow => ({
  roomId: ROOM,
  name: "[UNIT_TEST]呼びかけ",
  description: "",
  visibility: "public",
  departmentId: DEPT,
  purpose: "normal",
  deletedAt: null,
  version: 3,
  purging: false,
  isMember: true,
  openArchiveEventId: null,
  ...overrides,
});
/** 範囲外の人から見えない（未参加の非公開） */
const hidden = () => row({ visibility: "private", isMember: false });

/** 呼ばれた順に値を返す（最後の値を以後も返す） */
function sequence<T>(values: T[]) {
  let i = 0;
  return vi.fn(async () => {
    const value = values[Math.min(i, values.length - 1)];
    i += 1;
    return value;
  });
}

function channelRepository(options: {
  rows: (ManageRow | null)[];
  actorActive?: boolean;
}) {
  return {
    findForManage: sequence(options.rows),
    isUserActive: vi.fn(async () => options.actorActive ?? true),
  };
}

/** 偽の authorizer。can と authorize の可否を、それぞれ呼ばれた順に返す（authorize が偽なら FORBIDDEN を投げる） */
function authorizer(answers: { can?: boolean[]; authorize?: boolean[] } = {}) {
  const at = (list: boolean[] | undefined, n: number) =>
    list === undefined ? true : (list[Math.min(n, list.length - 1)] ?? false);
  let canCount = 0;
  let authorizeCount = 0;
  return {
    can: vi.fn(async () => at(answers.can, canCount++)),
    authorize: vi.fn(async () => {
      if (!at(answers.authorize, authorizeCount++))
        throw new AppError("FORBIDDEN", MESSAGES.forbidden);
    }),
  };
}

function closeCallRepository(options: {
  start?: boolean | Error;
  stop?: boolean | Error;
  stopped?: boolean | Error;
}) {
  const settle = <T>(value: T | Error) =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  return {
    startCloseCall: vi.fn(() => settle(options.start ?? true)),
    stopCloseCall: vi.fn(() => settle(options.stop ?? true)),
    isCloseCallStopped: vi.fn(() => settle(options.stopped ?? false)),
  };
}

function build(options: {
  repository: ReturnType<typeof closeCallRepository>;
  channels?: ReturnType<typeof channelRepository>;
  auth?: ReturnType<typeof authorizer>;
  now?: () => number;
}) {
  const channels = options.channels ?? channelRepository({ rows: [row()] });
  const auth = options.auth ?? authorizer();
  const manage = createChannelManageService(
    channels as unknown as ChannelRepository,
    { authorizer: auth } as never,
  );
  const now = options.now ?? vi.fn(() => NOW);
  return {
    service: createChannelComposerService(
      options.repository as never,
      { manage, now } as never,
    ),
    channels,
    auth,
    now,
  };
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    (value) => ({ resolved: value }),
    (error: unknown) => error,
  );
}

function expectAppError(
  error: unknown,
  expected: { code: string; message: string; reason?: string },
) {
  expect(error).toBeInstanceOf(AppError);
  const appError = error as AppError;
  expect(appError.code).toBe(expected.code);
  expect(appError.userMessage).toBe(expected.message);
  if (expected.reason !== undefined)
    expect(appError.details).toMatchObject({ reason: expected.reason });
}

const modes = [
  ["開始・延長", true],
  ["停止", false],
] as const;

/** 0行の後の読み直しで当たる理由（入口は通った後）。authorize の回数は入口の1回を含む合計 */
const reassertFailures = [
  [
    "行がない → 404",
    { rows: [row(), null] as (ManageRow | null)[] },
    { code: "NOT_FOUND", message: MESSAGES.notFound },
    1,
  ],
  [
    "見えなくなった（隠す 404）",
    { rows: [row(), hidden()], can: [false] },
    { code: "NOT_FOUND", message: MESSAGES.notFound },
    1,
  ],
  [
    "管理できなくなった → 403",
    { rows: [row(), row()], authorize: [true, false] },
    { code: "FORBIDDEN", message: MESSAGES.forbidden },
    2,
  ],
  [
    "アーカイブされた → 409",
    { rows: [row(), row({ deletedAt: ARCHIVED_AT })] },
    { code: "CONFLICT", message: MESSAGES.alreadyProcessed },
    2,
  ],
  [
    "削除中になった → 409 deleting",
    { rows: [row(), row({ deletedAt: ARCHIVED_AT, purging: true })] },
    { code: "CONFLICT", message: MESSAGES.deleting, reason: "deleting" },
    2,
  ],
] as const;

/** 入口（assertArchivable）で当たる理由。authorize の回数は入口だけ */
const entryFailures = [
  [
    "存在しない（404）",
    { rows: [null] as (ManageRow | null)[] },
    { code: "NOT_FOUND", message: MESSAGES.notFound },
    0,
  ],
  [
    "範囲外の未参加の非公開（隠す 404）",
    { rows: [hidden()], can: [false] },
    { code: "NOT_FOUND", message: MESSAGES.notFound },
    0,
  ],
  [
    "読めるが管理できない（403）",
    { rows: [row()], authorize: [false] },
    { code: "FORBIDDEN", message: MESSAGES.forbidden },
    1,
  ],
  [
    "アーカイブ済み（409）",
    { rows: [row({ deletedAt: ARCHIVED_AT })] },
    { code: "CONFLICT", message: MESSAGES.alreadyProcessed },
    1,
  ],
  [
    "通常以外（409）",
    { rows: [row({ purpose: "department" })] },
    { code: "CONFLICT", message: MESSAGES.archiveNotAllowed },
    1,
  ],
  [
    "削除中（409 deleting）",
    { rows: [row({ deletedAt: ARCHIVED_AT, purging: true })] },
    { code: "CONFLICT", message: MESSAGES.deleting, reason: "deleting" },
    1,
  ],
] as const;

describe.each(modes)(
  "#501 AC-3 呼びかけの %s（C-S1・C-S2）",
  (label, active) => {
    const written = (repository: ReturnType<typeof closeCallRepository>) =>
      active ? repository.startCloseCall : repository.stopCloseCall;
    const zeroRows = () =>
      closeCallRepository(active ? { start: false } : { stop: false });

    it(`#501 AC-3（${active ? "C-S1" : "C-S2"}）: ${label}の書き込みが行を返せば { calling: ${active} }（鍵は calling だけ）。読み直さず、isCloseCallStopped も読まない`, async () => {
      const repository = closeCallRepository({});
      const { service, channels } = build({ repository });
      expect(
        await service.setCloseCall(ACTOR_INFO, ROOM, { waitId: WAIT, active }),
      ).toEqual({ calling: active });
      expect(written(repository)).toHaveBeenCalledTimes(1);
      expect(
        active ? repository.stopCloseCall : repository.startCloseCall,
      ).not.toHaveBeenCalled();
      expect(channels.findForManage).toHaveBeenCalledTimes(1);
      expect(channels.isUserActive).not.toHaveBeenCalled();
      expect(repository.isCloseCallStopped).not.toHaveBeenCalled();
    });

    it.each(entryFailures)(
      `#501 AC-3（${active ? "C-S1" : "C-S2"}）: 入口で %s なら、その応答（文言の完全な一致）で、書き込まない。authorize の回数も確かめる`,
      async (_reason, setup, expected, authorizeCalls) => {
        const repository = closeCallRepository({});
        const { service, auth } = build({
          repository,
          channels: channelRepository({ rows: [...setup.rows] }),
          auth: authorizer({
            can: "can" in setup ? [...setup.can] : undefined,
            authorize: "authorize" in setup ? [...setup.authorize] : undefined,
          }),
        });
        const error = await failure(() =>
          service.setCloseCall(ACTOR_INFO, ROOM, { waitId: WAIT, active }),
        );
        expectAppError(error, expected);
        expect(auth.authorize).toHaveBeenCalledTimes(authorizeCalls);
        expect(repository.startCloseCall).not.toHaveBeenCalled();
        expect(repository.stopCloseCall).not.toHaveBeenCalled();
        expect(repository.isCloseCallStopped).not.toHaveBeenCalled();
      },
    );

    it(`#501 AC-3（${active ? "C-S1" : "C-S2"}）: 0行の後、読み直しで本人が無効なら、ほかの理由より先に 401 UNAUTHENTICATED「ログインしてください」で、読み直しの中ではチャンネルを読まない`, async () => {
      const repository = zeroRows();
      const { service, channels } = build({
        repository,
        channels: channelRepository({
          rows: [row(), null],
          actorActive: false,
        }),
      });
      const error = await failure(() =>
        service.setCloseCall(ACTOR_INFO, ROOM, { waitId: WAIT, active }),
      );
      expectAppError(error, {
        code: "UNAUTHENTICATED",
        message: MESSAGES.unauthenticated,
      });
      expect(channels.isUserActive).toHaveBeenCalledWith(ACTOR);
      expect(channels.findForManage).toHaveBeenCalledTimes(1);
      expect(repository.isCloseCallStopped).not.toHaveBeenCalled();
    });

    it.each(reassertFailures)(
      `#501 AC-3（${active ? "C-S1" : "C-S2"}・3回目の軽微1）: 0行の後の読み直しで %s（文言の完全な一致）。authorize の回数（入口を含む）も確かめ、isCloseCallStopped は読まない`,
      async (_reason, setup, expected, authorizeCalls) => {
        const repository = zeroRows();
        const { service, auth } = build({
          repository,
          channels: channelRepository({ rows: [...setup.rows] }),
          auth: authorizer({
            can: "can" in setup ? [...setup.can] : undefined,
            authorize: "authorize" in setup ? [...setup.authorize] : undefined,
          }),
        });
        const error = await failure(() =>
          service.setCloseCall(ACTOR_INFO, ROOM, { waitId: WAIT, active }),
        );
        expectAppError(error, expected);
        expect(auth.authorize).toHaveBeenCalledTimes(authorizeCalls);
        expect(repository.isCloseCallStopped).not.toHaveBeenCalled();
      },
    );

    it(`#501 AC-3（${active ? "C-S1" : "C-S2"}・3回目の重大2）: 0行で読み直しが通り、回が停止済み（isCloseCallStopped が真）なら { calling: false }。読むのは本人・その部屋・その回`, async () => {
      const repository = closeCallRepository(
        active
          ? { start: false, stopped: true }
          : { stop: false, stopped: true },
      );
      const { service, channels } = build({
        repository,
        channels: channelRepository({ rows: [row(), row()] }),
      });
      expect(
        await service.setCloseCall(ACTOR_INFO, ROOM, { waitId: WAIT, active }),
      ).toEqual({ calling: false });
      expect(channels.findForManage).toHaveBeenCalledTimes(2);
      expect(repository.isCloseCallStopped).toHaveBeenCalledTimes(1);
      expect(repository.isCloseCallStopped).toHaveBeenCalledWith({
        channelId: ROOM,
        actorId: ACTOR,
        waitId: WAIT,
      });
    });

    it(`#501 AC-3（${active ? "C-S1" : "C-S2"}・3回目の重大2）: 入口で許可 → 書き込みだけ不許可（0行）→ 読み直しで許可 → 停止済みでない → 409 CONFLICT「ほかの操作と重なりました。もう一度お試しください」（成功を返さない）`, async () => {
      const repository = closeCallRepository(
        active
          ? { start: false, stopped: false }
          : { stop: false, stopped: false },
      );
      const { service, auth } = build({
        repository,
        channels: channelRepository({ rows: [row(), row()] }),
      });
      const outcome = await failure(() =>
        service.setCloseCall(ACTOR_INFO, ROOM, { waitId: WAIT, active }),
      );
      expectAppError(outcome, {
        code: "CONFLICT",
        message: MESSAGES.retryConflict,
      });
      expect(outcome).not.toHaveProperty("resolved");
      expect(auth.authorize).toHaveBeenCalledTimes(2);
      expect(repository.isCloseCallStopped).toHaveBeenCalledTimes(1);
    });

    it(`#501 AC-3（${active ? "C-S1" : "C-S2"}・error-api）: 書き込みの失敗は受け止めずにそのまま伝わり、読み直さない`, async () => {
      const boom = new Error(`unit test failure: ${label}`);
      const repository = closeCallRepository(
        active ? { start: boom } : { stop: boom },
      );
      const { service, channels } = build({ repository });
      expect(
        await failure(() =>
          service.setCloseCall(ACTOR_INFO, ROOM, { waitId: WAIT, active }),
        ),
      ).toBe(boom);
      expect(channels.isUserActive).not.toHaveBeenCalled();
      expect(repository.isCloseCallStopped).not.toHaveBeenCalled();
    });

    it(`#501 AC-3（${active ? "C-S1" : "C-S2"}・error-api）: isCloseCallStopped の失敗もそのまま伝わる（成功にも 409 にもしない）`, async () => {
      const boom = new Error("unit test failure: isCloseCallStopped");
      const repository = closeCallRepository(
        active
          ? { start: false, stopped: boom }
          : { stop: false, stopped: boom },
      );
      const { service } = build({
        repository,
        channels: channelRepository({ rows: [row(), row()] }),
      });
      expect(
        await failure(() =>
          service.setCloseCall(ACTOR_INFO, ROOM, { waitId: WAIT, active }),
        ),
      ).toBe(boom);
    });
  },
);

describe("#501 AC-3 時刻の受け渡し（C-S1・C-S2）", () => {
  it("#501 AC-3（C-S1）: 開始・延長は now を1回だけ読み、expiresAtMs = now + 30,000、staleBeforeMs = now − 600,000 を本人・部屋・回・trace と一緒に渡す", async () => {
    const repository = closeCallRepository({});
    const now = vi.fn(() => NOW);
    const { service } = build({ repository, now });
    await service.setCloseCall(ACTOR_INFO, ROOM, {
      waitId: WAIT,
      active: true,
    });
    expect(now).toHaveBeenCalledTimes(1);
    expect(repository.startCloseCall).toHaveBeenCalledTimes(1);
    expect(repository.startCloseCall).toHaveBeenCalledWith({
      channelId: ROOM,
      actorId: ACTOR,
      waitId: WAIT,
      traceId: ACTOR_INFO.traceId,
      expiresAtMs: NOW + 30_000,
      staleBeforeMs: NOW - 600_000,
    });
  });

  it("#501 AC-3（C-S2）: 停止は now を1回だけ読み、nowMs = now、staleBeforeMs = now − 600,000 を本人・部屋・回・trace と一緒に渡す", async () => {
    const repository = closeCallRepository({});
    const now = vi.fn(() => NOW);
    const { service } = build({ repository, now });
    await service.setCloseCall(ACTOR_INFO, ROOM, {
      waitId: WAIT,
      active: false,
    });
    expect(now).toHaveBeenCalledTimes(1);
    expect(repository.stopCloseCall).toHaveBeenCalledTimes(1);
    expect(repository.stopCloseCall).toHaveBeenCalledWith({
      channelId: ROOM,
      actorId: ACTOR,
      waitId: WAIT,
      traceId: ACTOR_INFO.traceId,
      nowMs: NOW,
      staleBeforeMs: NOW - 600_000,
    });
  });
});

describe("#501 AC-3 一覧の Service の時計（C-S3）", () => {
  /** 実際の時計と違う値（差し込んだ時計が渡ることを直接比べる） */
  const CLOCK_MS = Date.parse("2027-03-04T05:06:07.891Z");
  let world: Awaited<ReturnType<typeof createThreadWorld>>;
  let parentId: string;
  const viewer = () => ({
    userId: world.bob.userId,
    traceId: "unit-auth-501-close-call-list",
  });

  beforeEach(async () => {
    world = await createThreadWorld("501ccs");
    parentId = await seedParent(world.channel, world.bob.userId, 1);
  });

  afterEach(async () => {
    await cleanupThreadScenario();
  });

  type Recorded = { name: string; args: unknown[] };

  /** 一覧4関数の呼び出しを記録し、readState.closeCall を指定の値に置き換える（ほかは本物の Repository の結果のまま） */
  function recordingService(repository: MessageRepository, closeCall: boolean) {
    const recorded: Recorded[] = [];
    const withFlag = <P extends { readState: object | null }>(page: P): P =>
      ({
        ...page,
        readState:
          page.readState === null ? null : { ...page.readState, closeCall },
      }) as P;
    const service = createMessageService(
      {
        ...repository,
        async listLatest(...args) {
          recorded.push({ name: "listLatest", args });
          return withFlag(await repository.listLatest(...args));
        },
        async listAfter(...args) {
          recorded.push({ name: "listAfter", args });
          return withFlag(await repository.listAfter(...args));
        },
        async listRepliesLatest(...args) {
          recorded.push({ name: "listRepliesLatest", args });
          return withFlag(await repository.listRepliesLatest(...args));
        },
        async listRepliesAfter(...args) {
          recorded.push({ name: "listRepliesAfter", args });
          return withFlag(await repository.listRepliesAfter(...args));
        },
      },
      { authorizer: fakeAuthorizer(), now: () => new Date(CLOCK_MS) },
    );
    return { service, recorded };
  }

  const branches = [
    [
      "list の最新（1017〜1032行の after なし）",
      "listLatest",
      (s: ReturnType<typeof createMessageService>) =>
        s.list(viewer(), world.channel, { limit: 10 }),
    ],
    [
      "list の続き（after あり）",
      "listAfter",
      (s: ReturnType<typeof createMessageService>) =>
        s.list(viewer(), world.channel, { after: ZERO, limit: 10 }),
    ],
    [
      "listReplies の最新（1040〜1062行の after なし）",
      "listRepliesLatest",
      (s: ReturnType<typeof createMessageService>) =>
        s.listReplies(viewer(), parentId, { limit: 10 }),
    ],
    [
      "listReplies の続き（after あり）",
      "listRepliesAfter",
      (s: ReturnType<typeof createMessageService>) =>
        s.listReplies(viewer(), parentId, { after: ZERO, limit: 10 }),
    ],
  ] as const;

  it.each(branches)(
    "#501 AC-3（C-S3・軽微3）: %s は、差し込んだ時計の getTime() の値を %s の第5引数に渡し、closeCall が真なら closeCall: true を付ける",
    async (_label, name, run) => {
      expect(CLOCK_MS).not.toBe(Date.now());
      await withMessages(env, async (repository) => {
        const { service, recorded } = recordingService(repository, true);
        const page = await run(service);
        expect(recorded.map((r) => r.name)).toEqual([name]);
        expect(recorded[0]?.args).toHaveLength(5);
        expect(recorded[0]?.args[4]).toBe(CLOCK_MS);
        expect(page).toMatchObject({ closeCall: true });
      });
    },
  );

  it.each(branches)(
    "#501 AC-3（C-S3）: %s は、closeCall が偽なら項目そのものを付けない（false を出さない）",
    async (_label, name, run) => {
      await withMessages(env, async (repository) => {
        const { service, recorded } = recordingService(repository, false);
        const page = await run(service);
        expect(recorded.map((r) => r.name)).toEqual([name]);
        expect(page).not.toHaveProperty("closeCall");
      });
    },
  );
});
