// #501 PR-B1 AC-2・AC-4：書き込み中の報告と人数の Service（channel-composer.service.ts）の分岐と、時刻の受け渡し
// （計画 第2版 第3.3節 B1-S1〜S3）。書き込み中の Repository は偽物（vi.fn）にする。
// 人数の判定の順（401 → 404 → 403 → 409）は、本物のチャンネル管理の Service（createChannelManageService）に、
// 偽物のチャンネルの Repository と偽物の authorizer を渡して確かめる（assertArchivable・reassertArchivable の順を偽物で決めない）。
// 期待値の根拠：
//   統括の判断 T3（同じ番号・古い番号の報告は、資格があれば成功と同じ返答 { tracked: true }）
//   計画 第2.2節（報告は資格がないとき1種類の { tracked: false }。人数は 404・403・409。再認証と版は求めない。0行・NULL の後は無効な本人の 401 が先）
//   Skill「error-api」（エラーを受け止めない。成功に見える値（0）を返さない）
//   本人の決定（サーバーの時刻だけで判定。30秒）・計画 第2.3節（10分。Service が now を1回だけ呼び、同じ値から下限を作る）
// 実装が前提とする約束（実装前。報告に一覧を書いた）：
//   createChannelComposerService(repository, { manage, now })
//     repository：{ report(input): Promise<number>, isEligible(channelId, userId): Promise<boolean>,
//                   count({ channelId, actorId, countedAfterMs }): Promise<number | null> }
//     manage：createChannelManageService の戻り値（assertArchivable(actor, roomId)・reassertArchivable(actor, roomId) を持つ）
//     now：() => number（アプリの時計のミリ秒。省略時は Date.now）
//   .report(actor: { userId, traceId }, channelId, { tabId, seq, state }): Promise<{ tracked: boolean }>
//   .count(actor: { userId, traceId }, channelId): Promise<{ count: number }>
// データは架空。
import { describe, expect, it, vi } from "vitest";
import type { ChannelRepository } from "../db/channel.repository";
import { AppError } from "../lib/app-error";
import { createChannelComposerService } from "./channel-composer.service";
import { createChannelManageService } from "./channel-manage.service";

const ROOM = "01JTESTCMPROOM000000000001";
const ACTOR = "01JTESTCMPUSER000000000001";
const DEPT = "01JTESTCMPDEPT000000000001";
const TAB = "3f2a9c4e-8b71-4d0a-9e6f-1c2b3a4d5e6f";
const NOW = 1_798_000_000_123;
const ARCHIVED_AT = "2026-11-15T00:00:00.000Z";
const ACTOR_INFO = { userId: ACTOR, traceId: "unit-auth-501-composer" };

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
  name: "[UNIT_TEST]書き込み中",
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

/** 偽の authorizer。answers の順に、can と authorize の可否を返す（偽なら authorize は FORBIDDEN） */
function authorizer(answers: boolean[] = [true]) {
  let canCount = 0;
  let authorizeCount = 0;
  const at = (n: number) => answers[Math.min(n, answers.length - 1)] ?? false;
  return {
    can: vi.fn(async () => {
      const answer = at(canCount);
      canCount += 1;
      return answer;
    }),
    authorize: vi.fn(async () => {
      const answer = at(authorizeCount);
      authorizeCount += 1;
      if (!answer)
        throw new AppError("FORBIDDEN", "この操作を行う権限がありません");
    }),
  };
}

function composerRepository(options: {
  report?: number | Error;
  eligible?: boolean | Error;
  count?: number | null | Error;
}) {
  const settle = <T>(value: T | Error) =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  return {
    report: vi.fn(() => settle(options.report ?? 1)),
    isEligible: vi.fn(() => settle(options.eligible ?? true)),
    // null（管理の資格がない）を指定できるよう、?? ではなく鍵の有無で既定値を決める
    count: vi.fn(() => settle("count" in options ? options.count : 0)),
  };
}

function build(options: {
  composer: ReturnType<typeof composerRepository>;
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
      options.composer as never,
      {
        manage,
        now,
      } as never,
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

const reportBody = { tabId: TAB, seq: 2, state: "composing" as const };

describe("#501 AC-4 報告（B1-S1）", () => {
  it("#501 AC-4（B1-S1）: 書き込みが1行なら { tracked: true }（鍵は tracked だけ）。資格の読み直しはしない", async () => {
    const composer = composerRepository({ report: 1 });
    const { service, channels } = build({ composer });
    expect(await service.report(ACTOR_INFO, ROOM, reportBody)).toEqual({
      tracked: true,
    });
    expect(composer.isEligible).not.toHaveBeenCalled();
    // 報告は管理の判定を使わない（404・403 にしない）
    expect(channels.findForManage).not.toHaveBeenCalled();
  });

  it("#501 AC-4（B1-S1・T3）: 0行で資格があれば（同じ番号・古い番号）{ tracked: true }。読み直しは本人とその部屋で行う", async () => {
    const composer = composerRepository({ report: 0, eligible: true });
    const { service } = build({ composer });
    expect(await service.report(ACTOR_INFO, ROOM, reportBody)).toEqual({
      tracked: true,
    });
    expect(composer.isEligible).toHaveBeenCalledTimes(1);
    expect(composer.isEligible).toHaveBeenCalledWith(ROOM, ACTOR);
  });

  it("#501 AC-4（B1-S1）: 0行で資格がなければ { tracked: false }（存在しない・見えない・資格のないチャンネルを区別しない）", async () => {
    const composer = composerRepository({ report: 0, eligible: false });
    const { service, channels } = build({ composer });
    expect(await service.report(ACTOR_INFO, ROOM, reportBody)).toEqual({
      tracked: false,
    });
    expect(channels.findForManage).not.toHaveBeenCalled();
  });

  it("#501 AC-4（B1-S1・error-api）: Repository の書き込みの失敗は受け止めずにそのまま伝わり、資格を読み直さない", async () => {
    const boom = new Error("unit test failure: report");
    const composer = composerRepository({ report: boom });
    const { service } = build({ composer });
    expect(
      await failure(() => service.report(ACTOR_INFO, ROOM, reportBody)),
    ).toBe(boom);
    expect(composer.isEligible).not.toHaveBeenCalled();
  });

  it("#501 AC-4（B1-S1・error-api）: 資格の読み直しの失敗も、そのまま伝わる（false にしない）", async () => {
    const boom = new Error("unit test failure: eligible");
    const composer = composerRepository({ report: 0, eligible: boom });
    const { service } = build({ composer });
    expect(
      await failure(() => service.report(ACTOR_INFO, ROOM, reportBody)),
    ).toBe(boom);
  });
});

describe("#501 AC-2 人数（B1-S2）", () => {
  it("#501 AC-2（B1-S2）: 管理できれば、Repository の数を { count } で返す（鍵は count だけ。再認証は求めない）", async () => {
    const composer = composerRepository({ count: 2 });
    const { service } = build({ composer });
    expect(await service.count(ACTOR_INFO, ROOM)).toEqual({ count: 2 });
  });

  it("#501 AC-2（B1-S2）: 0人も数として返す", async () => {
    const composer = composerRepository({ count: 0 });
    const { service } = build({ composer });
    expect(await service.count(ACTOR_INFO, ROOM)).toEqual({ count: 0 });
  });

  it.each([
    [
      "存在しない・見えない（404）",
      { rows: [null] as (ManageRow | null)[], answers: [true] },
      "NOT_FOUND",
    ],
    [
      "読めるが管理できない（403）",
      { rows: [row()], answers: [false] },
      "FORBIDDEN",
    ],
    [
      "アーカイブ済み（409）",
      { rows: [row({ deletedAt: ARCHIVED_AT })], answers: [true] },
      "CONFLICT",
    ],
    [
      "通常以外（409）",
      { rows: [row({ purpose: "department" })], answers: [true] },
      "CONFLICT",
    ],
  ] as const)(
    "#501 AC-2（B1-S2）: 最初の判定で %s なら、その応答で、人数を数えない",
    async (_label, setup, code) => {
      const composer = composerRepository({ count: 1 });
      const { service } = build({
        composer,
        channels: channelRepository({ rows: [...setup.rows] }),
        auth: authorizer([...setup.answers]),
      });
      const error = await failure(() => service.count(ACTOR_INFO, ROOM));
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(code);
      expect(composer.count).not.toHaveBeenCalled();
    },
  );

  // コードレビュー1回目の軽微3：見えるが管理できない 403 は authorize で拒否の監査に残し、隠す 404 は authorize を呼ばない（存在を伝えず、監査にも残さない）
  it("#501 AC-2（B1-S2・軽微3）: 見えるが管理できない 403 は、操作者と部署の範囲で authorize を1回呼ぶ", async () => {
    const composer = composerRepository({ count: 1 });
    const { service, auth } = build({ composer, auth: authorizer([false]) });
    const error = await failure(() => service.count(ACTOR_INFO, ROOM));
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("FORBIDDEN");
    expect(auth.authorize).toHaveBeenCalledTimes(1);
    expect(auth.authorize).toHaveBeenCalledWith(
      { userId: ACTOR_INFO.userId },
      expect.anything(),
      expect.objectContaining({ departmentId: DEPT }),
    );
    expect(composer.count).not.toHaveBeenCalled();
  });

  it.each([
    [
      "範囲外の未参加の非公開",
      [row({ visibility: "private", isMember: false })] as (ManageRow | null)[],
    ],
    ["存在しない", [null] as (ManageRow | null)[]],
  ] as const)(
    "#501 AC-2（B1-S2・軽微3）: 隠す 404（%s）は authorize を呼ばない",
    async (_label, rows) => {
      const composer = composerRepository({ count: 1 });
      const { service, auth } = build({
        composer,
        channels: channelRepository({ rows: [...rows] }),
        auth: authorizer([false]),
      });
      const error = await failure(() => service.count(ACTOR_INFO, ROOM));
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("NOT_FOUND");
      expect(auth.authorize).not.toHaveBeenCalled();
      expect(composer.count).not.toHaveBeenCalled();
    },
  );

  it("#501 AC-2（B1-S2）: 最初の判定で削除中なら 409 reason: deleting で、人数を数えない", async () => {
    const composer = composerRepository({ count: 1 });
    const { service } = build({
      composer,
      channels: channelRepository({
        rows: [row({ deletedAt: ARCHIVED_AT, purging: true })],
      }),
    });
    const error = await failure(() => service.count(ACTOR_INFO, ROOM));
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      code: "CONFLICT",
      details: { reason: "deleting" },
    });
    expect(composer.count).not.toHaveBeenCalled();
  });

  it("#501 AC-2（B1-S2）: NULL の後、本人が無効なら、ほかの理由（行がない）より先に 401", async () => {
    const composer = composerRepository({ count: null });
    const { service, channels } = build({
      composer,
      channels: channelRepository({ rows: [row(), null], actorActive: false }),
    });
    const error = await failure(() => service.count(ACTOR_INFO, ROOM));
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("UNAUTHENTICATED");
    expect(channels.isUserActive).toHaveBeenCalledWith(ACTOR);
  });

  it.each([
    [
      "行がない → 404",
      { rows: [row(), null] as (ManageRow | null)[], answers: [true] },
      { code: "NOT_FOUND" },
    ],
    [
      "管理できなくなった → 403",
      { rows: [row(), row()], answers: [true, false] },
      { code: "FORBIDDEN" },
    ],
    [
      "アーカイブされた → 409",
      { rows: [row(), row({ deletedAt: ARCHIVED_AT })], answers: [true] },
      { code: "CONFLICT" },
    ],
    [
      "削除中になった → 409 deleting",
      {
        rows: [row(), row({ deletedAt: ARCHIVED_AT, purging: true })],
        answers: [true],
      },
      { code: "CONFLICT", details: { reason: "deleting" } },
    ],
  ] as const)(
    "#501 AC-2（B1-S2）: NULL の後の読み直しで %s",
    async (_label, setup, expected) => {
      const composer = composerRepository({ count: null });
      const { service } = build({
        composer,
        channels: channelRepository({ rows: [...setup.rows] }),
        auth: authorizer([...setup.answers]),
      });
      const error = await failure(() => service.count(ACTOR_INFO, ROOM));
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject(expected);
    },
  );

  it("#501 AC-2（B1-S2・error-api）: NULL の後、読み直してもどれにも当たらなければ AppError でない例外（0 を返さない）", async () => {
    const composer = composerRepository({ count: null });
    const { service } = build({
      composer,
      channels: channelRepository({ rows: [row(), row()] }),
    });
    const outcome = await failure(() => service.count(ACTOR_INFO, ROOM));
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome).not.toBeInstanceOf(AppError);
    expect(outcome).not.toEqual({ resolved: { count: 0 } });
  });

  // 重い検査の第5.5節の5：応答はどちらも 500 だが、記録で原因を追えるよう、例外の文言を確かめる
  it("#501 AC-2（B1-S2・error-api）: NULL の後、どれにも当たらない例外は、原因を特定できないことを文言で示す", async () => {
    const composer = composerRepository({ count: null });
    const { service } = build({
      composer,
      channels: channelRepository({ rows: [row(), row()] }),
    });
    const outcome = await failure(() => service.count(ACTOR_INFO, ROOM));
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toBe(
      "書き込み中の人数が NULL になった原因を特定できません",
    );
  });

  // 重い検査の第5.5節の6：読み直しで操作者が無効なときの 401 は、code だけでなく利用者に見える文言も決めたもの
  it("#501 AC-2（B1-S2）: reassertArchivable で操作者が無効なら 401 UNAUTHENTICATED「ログインしてください」で、チャンネルを読まない", async () => {
    const channels = channelRepository({ rows: [row()], actorActive: false });
    const manage = createChannelManageService(
      channels as unknown as ChannelRepository,
      { authorizer: authorizer() } as never,
    );
    const error = await failure(() =>
      manage.reassertArchivable(ACTOR_INFO, ROOM),
    );
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("UNAUTHENTICATED");
    // 応答の本文の文言（error-handler が userMessage をそのまま返す）
    expect((error as AppError).userMessage).toBe("ログインしてください");
    expect(channels.isUserActive).toHaveBeenCalledWith(ACTOR);
    expect(channels.findForManage).not.toHaveBeenCalled();
  });

  it("#501 AC-2（B1-S2・error-api）: Repository の数の失敗は受け止めずにそのまま伝わる", async () => {
    const boom = new Error("unit test failure: count");
    const composer = composerRepository({ count: boom });
    const { service } = build({ composer });
    expect(await failure(() => service.count(ACTOR_INFO, ROOM))).toBe(boom);
  });
});

describe("#501 AC-4 時刻の受け渡し（B1-S3）", () => {
  it("#501 AC-4（B1-S3）: 報告は now を1回だけ読み、nowMs = now、staleBeforeMs = now − 600,000 を本人・部屋・入力と一緒に渡す", async () => {
    const composer = composerRepository({ report: 1 });
    const now = vi.fn(() => NOW);
    const { service } = build({ composer, now });
    await service.report(ACTOR_INFO, ROOM, {
      tabId: TAB,
      seq: 7,
      state: "ended",
    });
    expect(now).toHaveBeenCalledTimes(1);
    expect(composer.report).toHaveBeenCalledTimes(1);
    expect(composer.report).toHaveBeenCalledWith({
      channelId: ROOM,
      userId: ACTOR,
      tabId: TAB,
      seq: 7,
      state: "ended",
      nowMs: NOW,
      staleBeforeMs: NOW - 600_000,
    });
  });

  it("#501 AC-1・AC-2（B1-S3）: 人数は now を1回だけ読み、countedAfterMs = now − 30,000 を操作者・部屋と一緒に渡す", async () => {
    const composer = composerRepository({ count: 1 });
    const now = vi.fn(() => NOW);
    const { service } = build({ composer, now });
    await service.count(ACTOR_INFO, ROOM);
    expect(now).toHaveBeenCalledTimes(1);
    expect(composer.count).toHaveBeenCalledTimes(1);
    expect(composer.count).toHaveBeenCalledWith({
      channelId: ROOM,
      actorId: ACTOR,
      countedAfterMs: NOW - 30_000,
    });
  });
});
