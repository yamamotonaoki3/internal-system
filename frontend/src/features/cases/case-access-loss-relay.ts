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
import {
  captureLoginGeneration,
  compareLoginGeneration,
  isOtherLogin,
  matchLoginGeneration,
  readLoginGeneration,
} from "../auth";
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
 * 確かめの間に、最後に確かめたのと別のログインで届いて預かった合図。login はその合図を受けた時点のいまのログインの世代（見分けられた値か、
 * 既知の世代が消えて記録なしになった null。#151 再レビュー 1f93afbd ②）。
 * unconfirmed：そのログインの確かめが引き受けたが、例外で終わって確かめ終えていない（#151 再レビュー 4878420a ②）か、
 * 本人の操作を待つ間に、ログインし直したか分からないまま受けた（#551 回答71）。どちらも終わった後に世代によらず1回確かめる
 */
type HeldHint = {
  hint: CaseAccessLossHint;
  login: string | null;
  /** 受けた順（確かめを始めた順と同じ採番。空の合図を、受けた後に始めた確かめが引き受けたかを、順で結ぶ。#151 再レビュー 8ff1e9aa ④） */
  received: number;
  unconfirmed?: boolean;
};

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
  const hintedDuring = new Map<string, HeldHint>();
  // 本人の操作の結果を待っている案件（#551 回答71：ログインし直したか分からない新しい合図を預かるのは、この間だけ）
  const awaitingOwn = new Set<string>();
  // 合図を預けた順と、確かめを始めた順の採番（案件をまたいで1つ。端末のメモリだけに持つ）
  let sequence = 0;

  /** 合図を受けて確かめてよい状態か（本人・入口の状態に加え、その案件の参加者の概要か、部屋・スレッドの取得の実績を持つ） */
  const mayCheck = (userId: string, caseId: string): boolean => {
    if (!mayRelay(queryClient, userId)) return false;
    const cached = queryClient.getQueryData<CaseSummary>(
      caseKeys.summary(userId, caseId),
    );
    return (
      cached?.isParticipant === true ||
      caseRoomEvidence(queryClient, userId, caseId) !== undefined
    );
  };

  /**
   * 確かめを始めるとき、同じログインで預かった合図を、この確かめで引き受ける（確かめ終えたら、片付けで重ねて取らない。
   * #151 再レビュー 4878420a ②：片付けの時に世代を読めないだけで、確認済みの合図をもう一度取らない）。後から届いた合図は別に残る
   */
  const takeOverHint = (
    userId: string,
    caseId: string,
    login: string | null,
    started: number,
  ): HeldHint | undefined => {
    const held = hintedDuring.get(caseId);
    if (held === undefined || held.hint.userId !== userId) return undefined;
    // 鍵が消えた間に預かった合図（login が空）は、空をどの世代にも一致させず、その合図を受けた後に始めた確かめ（後から保存された
    // 世代のものでも）だけが引き受ける（#151 再レビュー 8ff1e9aa ④。引き受けないと、その確かめの例外で未確認として回収されず、
    // 参加者の答えの後に片付けで世代を読めないだけで、もう一度取ってしまう）。確かめを始めた後に届いた合図は、別に残る
    const covered =
      held.login === null ? held.received < started : held.login === login;
    if (!covered) return undefined;
    hintedDuring.delete(caseId);
    return held;
  };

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
    sequence += 1;
    const covered = takeOverHint(userId, caseId, login, sequence);
    try {
      await judgeAndRelay(userId, caseId, rechecked, login);
    } catch (error) {
      // 引き受けた合図を確かめ終えずに例外で終わった：未確認として残す（後から別の合図が届いていれば、そちらを残す）
      if (covered !== undefined && !hintedDuring.has(caseId))
        hintedDuring.set(caseId, { ...covered, unconfirmed: true });
      throw error;
    }
  };

  const judgeAndRelay = async (
    userId: string,
    caseId: string,
    rechecked: boolean,
    login: string | null,
  ): Promise<void> => {
    const verdict = await judgeHintedSummary(caseId);
    if (
      verdict === "outsider" &&
      !rechecked &&
      matchLoginGeneration(login) === "changed"
    ) {
      // 追加の取得の直前にも、本人・入口・実績を照らす（別人・入口の開始・実績の消失なら取らない。#151 再レビュー 4878420a ②）
      if (mayCheck(userId, caseId)) await confirmOutsider(userId, caseId, true);
      return;
    }
    // 確かめの間に、利用者が替わった・入口が動き出したなら、捨てる
    if (verdict !== "outsider" || !mayRelay(queryClient, userId)) return;
    // このタブの本人のアーカイブの結果を待っているときは、結果が出てから（成功なら読み込み直さない。#151）。
    // 待つ間も確かめ中の印を持つため、決着（行った・投げた・成功・破棄）まで、この関数を終えない
    let recheck: Promise<void> | undefined;
    awaitingOwn.add(caseId);
    await new Promise<void>((resolve, reject) => {
      afterOwnArchive(
        queryClient,
        userId,
        caseId,
        () => {
          awaitingOwn.delete(caseId);
          if (!mayRelay(queryClient, userId)) return;
          // 待つ間にログインし直していたら、待つ前の答えを使い回さない
          if (!rechecked && matchLoginGeneration(login) === "changed") {
            if (mayCheck(userId, caseId))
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
          awaitingOwn.delete(caseId);
          if (settlement.kind === "threw") reject(settlement.error);
          else resolve();
        },
      );
    });
    await recheck;
  };

  /** 確かめの最中に受けた同じ人の新しい合図を、条件に合えば預かる（終わった後に1回確かめる） */
  const holdDuringCheck = (userId: string, caseId: string): void => {
    // 確かめの間の合図は重ねない。ただし、最後に確かめを始めたのと別のログインの合図は、終わった後に1回確かめる
    // （本人の操作を待つ間に、別のログインで届いた独立した合図を捨てない。#151 再レビュー 436c94cc ②）。
    // 受けた時点のログインを控え、そのログインの確かめが引き受けたら重ねない（4878420a ②）
    // 既知の世代で確かめている間に鍵が消えた（別のタブのログインで、前の世代の削除だけが成功し、新しい世代の保存に失敗した）ときも、
    // 別のログインの合図として預かる（#151 再レビュー 1f93afbd ②）。
    // 本人の操作の結果を待つ間に、ログインし直したか分からない（保存先の読取を拒まれた・最初から双方に記録が無い）ときは、同じ利用者と
    // 確かめた（mayCheck）新しい合図なので、未確認として預かり、終わった後に1回だけ確かめ直す（#551 回答71 A。受けた後に始めた
    // 確かめが引き受けたら重ねない）。最初の取得の最中は預からない
    // 世代は1回だけ読み、この受信の判定はその読取結果だけで決める（#551 回答71。読み直すと、1回目と2回目の間に鍵が変わったとき
    // 同じ受信の中で答えが割れる。確かめ直しの直前は relay の始めで本人・入口・実績を照らす）
    const current = readLoginGeneration();
    const checked = checkedLogin.get(caseId) ?? null;
    const match = compareLoginGeneration(checked, current);
    if (
      isOtherLogin(checked, current) ||
      (current === null && match === "changed")
    ) {
      sequence += 1;
      hintedDuring.set(caseId, {
        hint: { userId, caseId },
        login: current,
        received: sequence,
      });
    } else if (match === "unknown" && awaitingOwn.has(caseId)) {
      sequence += 1;
      hintedDuring.set(caseId, {
        hint: { userId, caseId },
        login: null,
        received: sequence,
        unconfirmed: true,
      });
    }
  };

  const relay = async ({ userId, caseId }: CaseAccessLossHint) => {
    if (!mayCheck(userId, caseId)) return;
    if (verifying.has(caseId)) {
      holdDuringCheck(userId, caseId);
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
    if (
      later === undefined ||
      (later.unconfirmed !== true && !needsAnotherCheck(checked))
    ) {
      if (failure !== null) throw failure.error;
      return;
    }
    // 例外は標準の報告に1回渡し、預かった合図を、いまの本人・入口・ログインで1回確かめる（relay の始めで照らす）
    if (failure !== null) reportError(failure.error);
    await relay(later.hint);
  };

  return subscribeCaseAccessLoss((hint) => {
    relay(hint).catch((error: unknown) => reportError(error));
  });
}
