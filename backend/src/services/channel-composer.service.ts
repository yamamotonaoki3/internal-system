// Service：書き込み中の報告と人数（#501。C-249・ADR-0052）。HTTP も DB のライブラリも知らない。
// 報告（全社員）：資格がないときの応答は1種類（{ tracked: false }）にそろえ、チャンネルの有無・見え方を伝えない。管理の判定は使わない。
//   0行のときだけ資格を読み直し、資格があれば同じ番号・古い番号の再送（成功と同じ { tracked: true }。統括の判断 T3）。
// 人数（アーカイブできる人）：アーカイブと同じ判定の順（404 → 403 → 種類・状態 409。再認証と版は求めない）の後に数える。
//   集計が NULL（確かめた後に資格・状態が変わった）なら、401 を先に読み直す。どれにも当たらなければ例外にする（0 にしない）。
// アーカイブ前の呼びかけ（#501 PR-B2。ADR-0054。アーカイブできる人）：人数と同じ判定の順の後に、待機1回（waitId）の開始・延長・停止を書く。
//   書き込みが0行なら資格を読み直し（401 を先に）、通った時だけ回の行を読む。停止済みなら { calling: false }、違えば 409（停止を確かめられないので成功を返さない）。
// 時計は1回の操作につき1回だけ読み、同じ値から下限を作って Repository に渡す（Repository は時計も定数も持たない）。
import {
  withChannelComposers,
  type ChannelComposerRepository,
} from "../db/channel-composer.repository";
import type { ComposerState } from "../db/channel-composer.sql";
import { AppError } from "../lib/app-error";
import {
  createChannelManageService,
  RETRY_CONFLICT_MESSAGE,
  withChannelManageService,
  type ChannelManageActor,
} from "./channel-manage.service";

/** 最後に採用した報告から数え続ける時間（本人の決定：通信が切れた人は最後の確認から30秒は数える） */
export const COMPOSER_HOLD_MS = 30_000;
/**
 * 終了した行・期限の切れた行を、遅れて届いた古い要求を断るために残す時間。過ぎた行は次の報告の書き込みで消す。
 * 端末の打ち切りは10秒で、30秒の判定より十分長く、行の数を小さく保てる値（計画 第2.3節）
 */
export const STALE_ROW_RETENTION_MS = 600_000;
/**
 * 最後に採用した呼びかけの開始・延長から、印を出し続ける時間（計画 第2.3節。29,999 ミリ秒まで出る）。
 * 書き込み中の COMPOSER_HOLD_MS と値は同じだが、意味（数え続ける時間と、印を出す時間）と変える理由が違うので分ける
 */
export const CLOSE_CALL_TTL_MS = 30_000;

type ChannelManage = Pick<
  ReturnType<typeof createChannelManageService>,
  "assertArchivable" | "reassertArchivable"
>;

type ChannelComposerDependencies = {
  manage: ChannelManage;
  /** アプリの時計（ミリ秒）。省略時は Date.now */
  now?: () => number;
};

export function withChannelComposerService<T>(
  env: Env,
  run: (service: ReturnType<typeof createChannelComposerService>) => Promise<T>,
): Promise<T> {
  return withChannelComposers(env, (repository) =>
    withChannelManageService(env, (manage) =>
      run(createChannelComposerService(repository, { manage })),
    ),
  );
}

export function createChannelComposerService(
  repository: ChannelComposerRepository,
  deps: ChannelComposerDependencies,
) {
  const now = deps.now ?? (() => Date.now());

  return {
    async report(
      actor: ChannelManageActor,
      channelId: string,
      input: { tabId: string; seq: number; state: ComposerState },
    ): Promise<{ tracked: boolean }> {
      const nowMs = now();
      const written = await repository.report({
        channelId,
        userId: actor.userId,
        tabId: input.tabId,
        seq: input.seq,
        state: input.state,
        nowMs,
        staleBeforeMs: nowMs - STALE_ROW_RETENTION_MS,
      });
      if (written === 1) return { tracked: true };
      return {
        tracked: await repository.isEligible(channelId, actor.userId),
      };
    },

    async count(
      actor: ChannelManageActor,
      channelId: string,
    ): Promise<{ count: number }> {
      await deps.manage.assertArchivable(actor, channelId);
      const nowMs = now();
      const counted = await repository.count({
        channelId,
        actorId: actor.userId,
        countedAfterMs: nowMs - COMPOSER_HOLD_MS,
      });
      if (counted !== null) return { count: counted };
      await deps.manage.reassertArchivable(actor, channelId);
      throw new Error("書き込み中の人数が NULL になった原因を特定できません");
    },

    async setCloseCall(
      actor: ChannelManageActor,
      channelId: string,
      input: { waitId: string; active: boolean },
    ): Promise<{ calling: boolean }> {
      await deps.manage.assertArchivable(actor, channelId);
      const nowMs = now();
      const key = { channelId, actorId: actor.userId, waitId: input.waitId };
      const staleBeforeMs = nowMs - STALE_ROW_RETENTION_MS;
      const written = input.active
        ? await repository.startCloseCall({
            ...key,
            traceId: actor.traceId,
            expiresAtMs: nowMs + CLOSE_CALL_TTL_MS,
            staleBeforeMs,
          })
        : await repository.stopCloseCall({
            ...key,
            traceId: actor.traceId,
            nowMs,
            staleBeforeMs,
          });
      if (written) return { calling: input.active };
      // 0行は「停止済みの回」か「書き込みの時点で管理できなかった」。読み直しは今の資格しか見ないので、
      // 通った後に回の行を読み、停止済みと確かめられた時だけ成功を返す
      await deps.manage.reassertArchivable(actor, channelId);
      if (await repository.isCloseCallStopped(key)) return { calling: false };
      throw new AppError("CONFLICT", RETRY_CONFLICT_MESSAGE);
    },
  };
}
