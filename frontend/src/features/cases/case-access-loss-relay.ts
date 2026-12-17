// ほかのタブで確定した資格の喪失の合図を受けたタブの処理（#341・利用者の決定 Q1〜Q5）。合図は「確かめのきっかけ」にだけ使う。
// 合図の利用者とセッションのキャッシュの利用者が同じで、その案件の参加者の概要、または同じ案件の部屋・スレッドの取得の実績（#339。C-210）を
// キャッシュに持つときだけ、概要をキャッシュの外で1回取り、
// 非参加・404 なら、入口で画面を隠して読み込み直す（知らせは lost）。片付け・下書きの消去・合図の送り返しはしない：
// 同じ Cookie を共有するタブでは、答えを返した利用者が画面の利用者と同じとは限らず（#298）、消すと戻らないため。読み込み直しで文書ごと消える。
// 概要をキャッシュに書かないのは、表示中の画面の判定（useCaseAccessLoss）を、この答えで動かさないため。
import type { QueryClient } from "@tanstack/react-query";
import {
  getAccessLossReloadState,
  requestAccessLossReload,
  subscribeCaseAccessLoss,
  type CaseAccessLossHint,
} from "../access-loss";
import {
  fetchCaseSummaryForVerification,
  type CaseSummary,
} from "./api/case-api";
import { caseKeys } from "./api/query-keys";
import { caseRoomEvidence, sessionUserId } from "./case-access-evidence";
import { captureLoginGeneration, matchLoginGeneration } from "../auth";
import { afterOwnArchive } from "./case-own-archive";
import { isApiError } from "./describe-error";

type HintedVerdict = "outsider" | "participant" | "unknown";

/** API の失敗（5xx・403・401・通信の失敗）は分からないとして扱う。それ以外（応答の検証の失敗・実装の例外）は投げる */
async function judgeHintedSummary(caseId: string): Promise<HintedVerdict> {
  try {
    const summary = await fetchCaseSummaryForVerification(caseId);
    return summary.isParticipant ? "participant" : "outsider";
  } catch (error) {
    if (!isApiError(error)) throw error;
    return error.status === 404 ? "outsider" : "unknown";
  }
}

/** 合図を受けてよい状態か（入口が待機・読み込み直しの最中でなく、セッションの利用者が合図の利用者と同じ） */
function mayRelay(queryClient: QueryClient, userId: string): boolean {
  return (
    getAccessLossReloadState() === "idle" &&
    sessionUserId(queryClient) === userId
  );
}

/**
 * 預かった合図を、終わった後に確かめ直すか：最後に確かめたログインのままと分かるときだけ重ねない（#151 再レビュー 550a4bfb ②）。
 * 見分けられない・世代を読めないときは確かめ直す（確かめてから入口を呼ぶので、安全な側）。読み取りの例外は標準の報告に渡す
 */
function needsAnotherCheck(checked: string | null): boolean {
  try {
    return matchLoginGeneration(checked) !== "same";
  } catch (error) {
    reportError(error);
    return true;
  }
}

/** 合図の受信を登録する。返り値は解除の関数。アプリでは main.tsx で1回だけ呼ぶ */
export function installCaseAccessLossRelay(
  queryClient: QueryClient,
): () => void {
  // 同じ案件の確かめを重ねない印。本人の操作の結果を待つ間と、待った後の確かめ直しが終わるまで持つ（#151 再レビュー 436c94cc ②。C-208(10)）
  const verifying = new Set<string>();
  // 案件ごとに、最後に確かめを始めたログインの世代（確かめの間に別のログインで届いた合図を、待った後に1回だけ確かめるため）
  const checkedLogin = new Map<string, string | null>();
  // 確かめの間に、最後に確かめたのと別のログインで届いた合図（捨てずに、終わった後に1回確かめる）
  const hintedDuring = new Map<string, CaseAccessLossHint>();

  /**
   * いまのログインで確かめ、非参加・404 なら入口を呼ぶ。確かめの間・本人の操作の結果を待つ間に、別のタブで同じ人がログインし直していたら、
   * 前のログインの答えだけで喪失の知らせを出さず、いまのログインで1回だけ確かめ直す（#151 再レビュー ab13afc3・9baf8eb8 重大2。
   * もう一度ログインし直した・見分けられないときは、これまでどおり読み込み直して画面を隠す）
   */
  const confirmOutsider = async (
    userId: string,
    caseId: string,
    rechecked: boolean,
  ): Promise<void> => {
    // 確かめを始める前のログインの世代。待つのは、このログインで送った本人の操作だけ（#151 再レビュー：前のログインの操作が
    // 結果待ちのまま、ログインし直した後の確かめの 404 で、前の操作を待って入口を遅らせない）
    const login = captureLoginGeneration();
    checkedLogin.set(caseId, login);
    const verdict = await judgeHintedSummary(caseId);
    if (
      verdict === "outsider" &&
      !rechecked &&
      matchLoginGeneration(login) === "changed"
    ) {
      await confirmOutsider(userId, caseId, true);
      return;
    }
    // 確かめの間に、利用者が替わった・入口が動き出したなら、捨てる
    if (verdict !== "outsider" || !mayRelay(queryClient, userId)) return;
    // このタブの本人のアーカイブの結果を待っているときは、結果が出てから（成功なら読み込み直さない。#151）。
    // 待つ間も確かめ中の印を持つため、決着（行った・投げた・成功・破棄）まで、この関数を終えない
    let recheck: Promise<void> | undefined;
    await new Promise<void>((resolve, reject) => {
      afterOwnArchive(
        queryClient,
        userId,
        caseId,
        () => {
          if (!mayRelay(queryClient, userId)) return;
          // 待つ間にログインし直していたら、待つ前の答えを使い回さない
          if (!rechecked && matchLoginGeneration(login) === "changed") {
            recheck = confirmOutsider(userId, caseId, true);
            return;
          }
          void requestAccessLossReload(queryClient, {
            ownerId: userId,
            reason: "lost",
            caseId,
          });
        },
        login,
        (settlement) => {
          if (settlement.kind === "threw") reject(settlement.error);
          else resolve();
        },
      );
    });
    await recheck;
  };

  const relay = async ({ userId, caseId }: CaseAccessLossHint) => {
    if (!mayRelay(queryClient, userId)) return;
    const cached = queryClient.getQueryData<CaseSummary>(
      caseKeys.summary(userId, caseId),
    );
    if (
      cached?.isParticipant !== true &&
      caseRoomEvidence(queryClient, userId, caseId) === undefined
    )
      return;
    if (verifying.has(caseId)) {
      // 確かめの間の合図は重ねない。ただし、最後に確かめを始めたのと別のログインの合図は、終わった後に1回確かめる
      // （本人の操作を待つ間に、別のログインで届いた独立した合図を捨てない。#151 再レビュー 436c94cc ②）
      if (matchLoginGeneration(checkedLogin.get(caseId) ?? null) === "changed")
        hintedDuring.set(caseId, { userId, caseId });
      return;
    }
    verifying.add(caseId);
    // 取得・待った後の想定外の例外でも印を外す（次の合図で確かめ直せる。#151 再レビュー ab13afc3）。例外でも、預かった合図は回収する
    // （#151 再レビュー 550a4bfb ②：追加の合図が来なくても、預かった別のログインの合図を確かめる）
    let failure: { error: unknown } | null = null;
    try {
      await confirmOutsider(userId, caseId, false);
    } catch (error) {
      failure = { error };
    } finally {
      verifying.delete(caseId);
    }
    const later = hintedDuring.get(caseId);
    hintedDuring.delete(caseId);
    // 確かめに使った世代の控えは、この確かめの単位で片付ける
    const checked = checkedLogin.get(caseId) ?? null;
    checkedLogin.delete(caseId);
    if (later === undefined || !needsAnotherCheck(checked)) {
      if (failure !== null) throw failure.error;
      return;
    }
    // 例外は標準の報告に1回渡し、預かった合図を、いまの本人・入口・ログインで1回確かめる（relay の始めで照らす）
    if (failure !== null) reportError(failure.error);
    await relay(later);
  };

  return subscribeCaseAccessLoss((hint) => {
    relay(hint).catch((error: unknown) => reportError(error));
  });
}
