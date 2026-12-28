// S-17 を開いたまま、ほかの参加者に外されたことを、自動の更新（部屋のメッセージ・TODO の取り直し）と、
// 添付の一覧の取り直し（公開範囲の変更の後など。#148）、TODO の履歴・削除済みの一覧の取り直し（149-C）の 403・404 から見つける（#308）。
// 403・404 は参加者のままでも起こりうる（perm.case.view がない等）ので、それだけで決めず、概要を取り直した結果で決める。
// 401 は共通の処理（セッション切れ）に、5xx・通信の失敗は既存の表示とポーリングの続きに任せる（AC-3）。
// 部屋・TODO のポーリングは 403・404 で止まるため、概要の取り直しが失敗したときは次の契機がない。中身を隠して再試行を出す（安全な側）。
// 概要の取り直しが 409 SESSION_USER_MISMATCH（画面の利用者とセッションの利用者の食い違い。#298・#376）なら、409 の後のセッションの取り直しを待ち、
// 切り替えの入口が動いたと確かめられたときだけ何もしない（文書ごと替わる）。それ以外は確かめられない（unverified）に倒す（Q14）。
// 拒否のきっかけは、全体の見張り（case-access-loss-monitor.ts）が1つの購読で受け、この画面の担当として登録した処理へ渡す（#339）。
// 概要を一度も取得していない画面の初回の概要が非参加・404 でも、その案件の部屋・スレッドの取得の実績があれば、喪失として確定する（#339。C-210）。
import {
  hashKey,
  isCancelledError,
  useQueryClient,
  type QueryCacheNotifyEvent,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { requestAccessLossReload } from "../../access-loss";
import { captureLoginGeneration } from "../../auth";
import { caseRoomEvidence, sessionUserId } from "../case-access-evidence";
import {
  acceptedLossPeriod,
  claimCaseVerification,
  type CaseAccessLossRoute,
  currentLossPeriod,
  confirmCaseAccessLossOnce,
  installCaseAccessLossMonitor,
  evidenceAtSummaryFetch,
  evidenceOfSummaryAnswer,
  isCaseLossUnsettled,
  isManualSummaryAnswer,
  isSummaryAnswerSettled,
  type LossEvidence,
  markSummaryAnswerSettled,
  noteParticipantAnswer,
  noteUnresolvedDenial,
  registerCaseAccessLossHandler,
  resetShownThreadsBeforeOwnArchive,
  startCaseParticipationPeriod,
} from "../case-access-loss-monitor";
import {
  isCaseNotFound,
  verifyBySummaryRefetchWithAnswer,
  type CaseAccessVerdict,
} from "../case-access-verification";
import type { CaseSummary } from "../api/case-api";
import { CASE_KEY_USER_ID_INDEX, caseKeys } from "../api/query-keys";
import {
  afterOwnArchive,
  forgetSucceededOwnArchive,
} from "../case-own-archive";
import {
  forgetCaseAfterLeave,
  forgetCaseContent,
  forgetArchivedCase,
  forgetCaseInLists,
  invalidateCaseLists,
} from "./useCaseWrites";

export { isCaseNotFound };

type Verdict = CaseAccessVerdict;

/**
 * 読み込み直しを求めるのは、この画面で参加者だったことを見た後に外されたと分かったときと、その案件の部屋・スレッドの取得の実績が
 * ある初回の非参加・404 のとき（片付けの後に呼ぶ。#338・C-206・C-210）。
 * 持ち主は、確定を始めた時点の利用者（この部品の userId。利用者が替わると部品ごと作り直される）
 */
function requestReloadOnce(
  requested: { current: boolean },
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  /** 喪失の根拠を得た時点のログインの世代（本人のアーカイブの記録を使うかを決める。#151 再レビュー 重大3） */
  login: string | null,
): void {
  if (requested.current) return;
  requested.current = true;
  requestReload(queryClient, userId, caseId, login);
}

/** 入口へ喪失を登録する（一度だけの印を見ない。独立した新しい根拠で、取り下げた後にも登録し直すため。#151 再レビュー 436c94cc ④） */
function requestReload(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  login: string | null,
): void {
  // 本人のアーカイブの結果を待っているときは、結果が出てから（成功なら求めない。#151 レビュー2回目 S3）
  afterOwnArchive(
    queryClient,
    userId,
    caseId,
    () => {
      void requestAccessLossReload(queryClient, {
        ownerId: userId,
        reason: "lost",
        caseId,
      });
    },
    login,
  );
}

/**
 * 参加者だったと見た後の喪失の根拠のログイン（#151 再レビュー 重大1）：概要のいまの状態を作った取得を、始めた時点の世代（見張りが控えたもの）。
 * 参加者の概要を表示し直した時点（participantLogin）ではない：前のログインで始めた取得に、表示し直した画面が合流して答えを受けることがあるため。
 * 画面が描いた答え（summaryAnswer）を渡されたら、その答えに結び付いた取得の開始の組を使う（#151 再レビュー 指摘1：答えの配布の前に
 * 次の取得が始まると、最後の取得の開始は、描いた答えのものではない）。渡されなければ、最後の取得の開始。
 * 取得をたどれなければ（見張りの登録の前に始まった・手で書いた状態）、参加者として見始めた時点
 */
function lossEvidence(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  participantEvidence: LossEvidence | undefined,
  summaryAnswer: unknown,
): LossEvidence {
  const query = queryClient
    .getQueryCache()
    .find({ queryKey: caseKeys.summary(userId, caseId), exact: true });
  const traced =
    summaryAnswer !== undefined
      ? evidenceOfSummaryAnswer(summaryAnswer)
      : query === undefined
        ? null
        : evidenceAtSummaryFetch(query);
  return traced ?? participantEvidence ?? UNTRACED;
}

/** 根拠をたどれない：世代は見分けられず（下書きを消さない）、どの下書きも根拠より後とみなす */
const UNTRACED: LossEvidence = { login: null, since: 0 };

/**
 * 確かめを始めた時点の参加の期間（遅れて届いた答えで、新しい期間の合図・下書きの印を使わせないため）と、確かめの経路
 * （list：スレッド一覧の行の消失。確かめられない・参加者のままなら、何もしない。計画 3 節）。
 * 利用者の世代では捨てない：この部品のキャッシュのキーと下書きは、確定を始めた利用者のもので、切り替えの後も、その利用者の分を片付ける（#338 P-11・#340 AC-2）
 */
type VerificationContext = {
  period: number;
  route: CaseAccessLossRoute;
  /** 始めた時点のログインの世代（別のタブでのログインし直しの後に届いた答えで、新しいセッションの下書きを消さない。#151 レビュー5回目 重大1） */
  login: string | null;
  /** 始めた時点の時刻（これより後に書かれた下書きは消さない。#151 再レビュー 重大2） */
  since: number;
  /**
   * この確かめの取り直しの答え（データ・エラーのオブジェクト）。画面が同じ答えを描いたとき、同じ取り直しを別の根拠として
   * 確定し直さないため（#151 再レビュー 436c94cc ①：世代を見分けられなかった事実を、描き直しの根拠で上書きしない）
   */
  answer?: unknown;
  /** その取り直しの番号（答えが届いた時点で、答えに結び付いた取得の番号。確定の根拠の番号に使う。#151 再レビュー 550a4bfb ③） */
  evidenceId?: number;
};

/**
 * 確定した喪失の、合図と下書きの処理（どちらも、同じ参加の期間で1回だけ。入口の後に呼ぶ）。
 * login は、喪失の根拠を得る前のログインの世代。見張りの側で照らす：別のログインと見分けたら、いまのログインで確かめ直してから行い、
 * 見分けられなければ、消さずに残っている可能性を知らせる（#151 質問48）
 */
function confirmLossOnce(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  roomId: string | null,
  period: number,
  { login, since, id }: LossEvidence,
): void {
  confirmCaseAccessLossOnce(queryClient, {
    userId,
    caseId,
    roomId,
    period,
    login,
    since,
    evidenceId: id,
  });
}

function verificationContext(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  route: CaseAccessLossRoute,
): VerificationContext {
  return {
    period: currentLossPeriod(queryClient, userId, caseId),
    route,
    since: Date.now(),
    login: captureLoginGeneration(),
  };
}

/**
 * 確かめの担当を得た後の文脈。世代の取得が想定外の例外を投げたら、標準の報告に渡し、見分けられない根拠（login: null）として
 * 確かめを続ける（下書きを消さずに中身を隠す。質問48 A の見分けられないときと同じ）。担当を得たまま例外を外へ投げると、
 * 確かめ中の印が残り、同じ利用者・案件の次の確かめを担当できなくなる（#151 再レビュー 9baf8eb8 重大3）
 */
function claimedVerificationContext(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  route: CaseAccessLossRoute,
): VerificationContext {
  try {
    return verificationContext(queryClient, userId, caseId, route);
  } catch (error) {
    reportError(error);
    return {
      period: currentLossPeriod(queryClient, userId, caseId),
      route,
      since: Date.now(),
      login: null,
    };
  }
}

/**
 * 確かめの答えの根拠（#151 再レビュー 4878420a ①④）。答えが、確かめで始めた取得とは別の取得（始めた取り直しを取り消して置き換えた、
 * 独立した取り直し）のものなら、その取得の開始の組（世代・時刻・番号）を使う：始めた時点の見分けられない世代・時刻に、別の取得の番号を混ぜない。
 * 同じ取得の答え（合流を含む）・どちらかの番号をたどれないときは、始めた時点の組に、答えの取得の番号を添える
 */
function evidenceOfVerification(
  { login, since }: Pick<VerificationContext, "login" | "since">,
  started: LossEvidence | null,
  answer: unknown,
): Pick<VerificationContext, "login" | "since" | "evidenceId"> {
  const answered = evidenceOfSummaryAnswer(answer);
  if (
    answered?.id !== undefined &&
    started?.id !== undefined &&
    answered.id !== started.id
  )
    return {
      login: answered.login,
      since: answered.since,
      evidenceId: answered.id,
    };
  return { login, since, evidenceId: answered?.id };
}

/**
 * 確かめの取り直しを始め、答えと、その答えの根拠を返す。始めた時点の文脈は、世代の取得が想定外の例外を投げても見分けられない根拠として続ける
 * （claimedVerificationContext。自動の確かめと手動の再試行で同じ扱い）。始めた取得の開始の組は、取り直しを始めた直後に控える（取得の開始は同期で控えられる）
 */
function startVerificationRefetch(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  route: CaseAccessLossRoute,
): Promise<{ verdict: Verdict; context: VerificationContext }> {
  const summaryKey = caseKeys.summary(userId, caseId);
  const { period, login, since } = claimedVerificationContext(
    queryClient,
    userId,
    caseId,
    route,
  );
  const answered = verifyBySummaryRefetchWithAnswer(queryClient, summaryKey);
  const query = queryClient
    .getQueryCache()
    .find({ queryKey: summaryKey, exact: true });
  const started = query === undefined ? null : evidenceAtSummaryFetch(query);
  return answered.then(({ verdict, answer }) => ({
    verdict,
    context: {
      period,
      route,
      answer,
      ...evidenceOfVerification({ login, since }, started, answer),
    },
  }));
}

/**
 * 初回の非参加・404 を確定してよいか：いまのセッションの利用者がこの画面の利用者で、その案件の部屋・スレッドの取得の実績がある。
 * 確定してよければ、実績から分かる部屋の ID（分からなければ null）、だめなら undefined
 */
function confirmedByEvidence(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  /** 参加者だったことを見ていないまま、参加者でないと確かめられた状態になった */
  firstOutsider: boolean,
): string | null | undefined {
  if (!firstOutsider || sessionUserId(queryClient) !== userId) return undefined;
  return caseRoomEvidence(queryClient, userId, caseId)?.roomId;
}

/** 概要で参加者でないと確かめられた状態に「なったとき」の片付け（149-C・#323・#363） */
function forgetAsOutsider(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  roomId: string | null,
  wasParticipant: boolean,
): void {
  void forgetCaseContent(queryClient, userId, caseId, roomId);
  // 一覧の行を直すのは、この画面で参加者だったと見ていたときだけ。見ていない非参加（作り直しの後・最初から非参加）は、
  // 古い概要のキャッシュかもしれず、それを根拠に行を外すと、参加者のままのとき戻らない（#363 コードレビュー3回目）。
  // その場合は、一覧に古い印だけを付け、サーバーの答えで取り直させる
  if (wasParticipant) void forgetCaseInLists(queryClient, userId, caseId);
  else void invalidateCaseLists(queryClient, userId);
}

/**
 * 実績で確定した初回の片付け（#339。C-210）。スレッドは、ほかの部屋の表示中のものを巻き込まないよう、この部屋のものだけ（"room"）。
 * 404 は、概要・案件一覧を非参加に書き換えない
 */
function forgetConfirmedOutsider(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  roomId: string | null,
  verdict: "lost" | "notFound",
): void {
  if (verdict === "lost") {
    void forgetCaseAfterLeave(queryClient, userId, caseId, roomId, "room");
    return;
  }
  void forgetCaseContent(queryClient, userId, caseId, roomId, "room");
  void invalidateCaseLists(queryClient, userId);
}

/** 概要の Query の状態の判定（取得の答えとして読む） */
function verdictOfSummaryState(
  data: CaseSummary | undefined,
  error: unknown,
): Verdict {
  if (error !== null && error !== undefined)
    return isCaseNotFound(error) ? "notFound" : "unverified";
  if (data?.archived === true) return "archived";
  return data?.isParticipant === true ? "participant" : "lost";
}

/**
 * この部品が開いてから、取得で届いた概要の答え（手での書き換え・取り消しでない成功か失敗）を受け取る仕組み
 * （初回の確定に使ってよいのは、取得して届いた答えだけ。開いた時点でキャッシュにあっただけの状態・手で書いたデータは使わない。計画 3 節の補足）
 */
type FreshSummary = {
  /**
   * 最後に届いた答えと、その取得を始めた時点のログインの世代（手での書き換え・Query の削除・購読の解除で捨てる）。
   * 世代は、応答の後ではなく取得の開始で控えたもの（#151 静的レビュー 重大1。見張りの loginAtSummaryFetch）
   */
  answer: FreshAnswer | null;
  /**
   * 答えを待っている初回の確定（届いたら1回だけ呼んで外す）。効果の解除・再登録（StrictMode など）をまたいで残し、
   * 再登録した購読が受ける。概要の Query が捨てられたら無効にする（作り直された Query に、古い実績・部屋の ID の文脈を引き継がない）
   */
  pending: {
    summaryHash: string;
    onAnswer: (answer: FreshAnswer) => void;
  } | null;
};

type FreshAnswer = { verdict: Verdict; evidence: LossEvidence };

/** 届いた答えを受け取る。届いていなければ、届いたときに受け取る（待ち） */
function whenFreshSummary(
  fresh: FreshSummary,
  summaryKey: ReturnType<typeof caseKeys.summary>,
  onAnswer: (answer: FreshAnswer) => void,
): void {
  if (fresh.answer !== null) {
    onAnswer(fresh.answer);
    return;
  }
  fresh.pending = { summaryHash: hashKey(summaryKey), onAnswer };
}

/** 取得で届いた答え（手での書き換え・取り消しは答えにしない。null）。答えでない更新は undefined */
function answerOfAction(
  event: QueryCacheNotifyEvent,
): Verdict | null | undefined {
  if (event.type !== "updated") return undefined;
  const { action } = event;
  if (action.type === "success")
    return action.manual === true
      ? null
      : verdictOfSummaryState(action.data as CaseSummary, null);
  if (action.type === "error" && !isCancelledError(action.error))
    return verdictOfSummaryState(undefined, action.error);
  return undefined;
}

/** 概要の Query の出来事から、取得で届いた答えを控え、待っている確定へ渡す。返り値は購読の解除（待ちは残す） */
function watchFreshSummary(
  queryClient: QueryClient,
  summaryKey: ReturnType<typeof caseKeys.summary>,
  fresh: FreshSummary,
): () => void {
  const summaryHash = hashKey(summaryKey);
  const cache = queryClient.getQueryCache();
  const stop = cache.subscribe((event) => {
    if (event.query.queryHash !== summaryHash) return;
    if (event.type === "removed") {
      fresh.answer = null;
      fresh.pending = null;
      return;
    }
    // 捨てられた Query に遅れて届いた応答は、使わない
    if (cache.get(summaryHash) !== event.query) return;
    const verdict = answerOfAction(event);
    if (verdict === undefined) return;
    if (verdict === null) {
      fresh.answer = null;
      return;
    }
    const answer = {
      verdict,
      evidence: evidenceAtSummaryFetch(event.query) ?? UNTRACED,
    };
    fresh.answer = answer;
    // 取得で参加者と分かった（復元された）：本人のアーカイブの成功の記録は、もう使わない（#151）。
    // 見張りへも取得ごとに渡す（参加の変化・描き直しが無くても、待たせている暫定の喪失の決着を見直す。#151 再レビュー 1f93afbd ④-1）
    if (verdict === "participant") {
      const ownerId = summaryKey[CASE_KEY_USER_ID_INDEX];
      const ownerCaseId = summaryKey[CASE_KEY_USER_ID_INDEX + 1];
      forgetSucceededOwnArchive(queryClient, ownerId, ownerCaseId);
      try {
        noteParticipantAnswer(
          queryClient,
          ownerId,
          ownerCaseId,
          answer.evidence,
        );
      } catch (error) {
        reportError(error);
      }
    }
    const pending = fresh.pending;
    if (pending?.summaryHash !== summaryHash) return;
    fresh.pending = null;
    // Query の出来事の購読の中で動く：想定外の例外を外へ投げると、取得の成功が失敗に変わる。標準の報告に渡す（#151 再レビュー 4878420a）
    try {
      pending.onAnswer(answer);
    } catch (error) {
      reportError(error);
    }
  });
  return () => {
    stop();
    fresh.answer = null;
  };
}

/**
 * 実績がある初回の非参加・404（#339。C-210）：概要の新しい答えで確定する。部屋の ID は、片付けより前に決めて渡す（N-3）。
 * 新しい答えが参加者・確かめられないなら、この契機からは確定しない
 */
function confirmFirstOutsider(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  roomOfCase: string | null,
  reloadRequested: { current: boolean },
  fresh: FreshSummary,
): void {
  const period = currentLossPeriod(queryClient, userId, caseId);
  // 世代は、答えの取得を始めた時点のもの（答えの後に控えると、待つ間のログインし直しを見落とす。#151 静的レビュー 重大1）
  whenFreshSummary(
    fresh,
    caseKeys.summary(userId, caseId),
    ({ verdict, evidence }) => {
      if (verdict !== "lost" && verdict !== "notFound") return;
      // 待つ間に、別の利用者に替わった・参加者に戻った：古い答えで確定しない
      if (
        sessionUserId(queryClient) !== userId ||
        currentLossPeriod(queryClient, userId, caseId) !== period
      )
        return;
      resetShownThreadsBeforeOwnArchive(queryClient, {
        userId,
        caseId,
        roomId: roomOfCase,
        login: evidence.login,
      });
      forgetConfirmedOutsider(queryClient, userId, caseId, roomOfCase, verdict);
      requestReloadOnce(
        reloadRequested,
        queryClient,
        userId,
        caseId,
        evidence.login,
      );
      confirmLossOnce(
        queryClient,
        userId,
        caseId,
        roomOfCase,
        period,
        evidence,
      );
    },
  );
}

/** 参加者だったと見た後に、概要が参加者でないと確かめられた状態になった：読み込み直しを求め、合図・下書きの処理へ進む */
function settleLostHere(
  queryClient: QueryClient,
  {
    userId,
    caseId,
    roomId,
  }: { userId: string; caseId: string; roomId: string | null },
  reloadRequested: { current: boolean },
  participantEvidence: LossEvidence | undefined,
  summaryAnswer: unknown,
): void {
  // 手で書いた非参加は、ここに来ない（呼び出し側で除く。#151 再レビュー ab13afc3・9baf8eb8 ④）。
  // 取得の開始を見ていない答え（見張りの登録の前に始まった取得）は取得の根拠なので、参加者として見始めた時点を根拠に進む
  const evidence = lossEvidence(
    queryClient,
    userId,
    caseId,
    participantEvidence,
    summaryAnswer,
  );
  requestReloadOnce(
    reloadRequested,
    queryClient,
    userId,
    caseId,
    evidence.login,
  );
  // 参加者だったと見た後の喪失に限る（見ていない非参加は、古い概要かもしれず、消すと戻らない。実績がある初回は confirmFirstOutsider）。
  // 想定外の例外は境界まで伝える
  confirmLossOnce(
    queryClient,
    userId,
    caseId,
    roomId,
    currentLossPeriod(queryClient, userId, caseId),
    evidence,
  );
}

/**
 * 参加者として見ていた画面が、手で書いた非参加・この画面の確かめで使った答えを描いた（#151 再レビュー 9baf8eb8 ④・436c94cc ④）：
 * 描いた答えは、新しい喪失の根拠にしない。画面が次に自分で取得した（独立した）答えを待ち、非参加・404 ならその取得の根拠で入口・合図・消去へ
 * 進む。入口へは一度だけの印を見ずに登録する（書いた側が確かめ直して取り下げた後でも、独立した根拠は登録し直す）。
 * 同じ値の答えは構造の共有で同じオブジェクトになり描き直しが起きないため、描画ではなく概要の Query の出来事で受ける。
 * 参加者の答えでは何もしない（参加の期間を進めない）。確かめられない答え（5xx・通信の失敗）では、次の取得の答えを待ち続ける
 */
function awaitIndependentFetch(
  queryClient: QueryClient,
  {
    userId,
    caseId,
    roomId,
  }: { userId: string; caseId: string; roomId: string | null },
  reloadRequested: { current: boolean },
  fresh: FreshSummary,
): void {
  const summaryHash = hashKey(caseKeys.summary(userId, caseId));
  // 描いた答えより後に届く取得の答えだけを待つ（手で書いた時点で、前の取得の答えは捨てられている。前の答えに頼らない）
  const makePending = (
    period: ReturnType<typeof currentLossPeriod>,
  ): NonNullable<FreshSummary["pending"]> => {
    const pending: NonNullable<FreshSummary["pending"]> = {
      summaryHash,
      onAnswer: ({ verdict, evidence }) => {
        if (verdict === "unverified") {
          fresh.pending ??= pending;
          return;
        }
        if (verdict !== "lost" && verdict !== "notFound") return;
        // 待ちを設けた後に参加の期間が進んでも、参加の証明より後に始めた取得の答えは、いまの期間の新しい喪失として受ける
        // （見張りの持越しの規則。期間の更新の前に設けた待ちで、後の独立した拒否を捨てない。#151 再レビュー 8ff1e9aa ①）。
        // 証明より前に始めた取得・たどれない取得の答えは、古い期間のものとして使わない。待ちは消さず、次の独立した取得の答えを待つ
        // （退けた古い答えで、後の本当の拒否を見落とさない。#151 再レビュー 04:07 重大3）。証明と重なる取得の答えは、見張りがいまのログインで確かめ直す
        if (sessionUserId(queryClient) !== userId) return;
        const accepted = acceptedLossPeriod(
          queryClient,
          userId,
          caseId,
          period,
          evidence.id,
        );
        if (accepted === null) {
          fresh.pending ??= pending;
          return;
        }
        reloadRequested.current = true;
        requestReload(queryClient, userId, caseId, evidence.login);
        confirmLossOnce(queryClient, userId, caseId, roomId, period, evidence);
        // この答えも重なりの確かめ直しに渡った（まだ決まっていない）：後の独立した取得の答えを、また一度受ける（項目56 重大3）
        // 次回の待ちに限り、この答えで持越しを認めた期間へ進める（古い期間のまま再登録し続けると、次の期間更新で新しい取得を2期間前と誤判定する。#551）
        if (isCaseLossUnsettled(queryClient, userId, caseId))
          fresh.pending ??=
            accepted === period ? pending : makePending(accepted);
      },
    };
    return pending;
  };
  fresh.pending = makePending(currentLossPeriod(queryClient, userId, caseId));
}

/**
 * 確かめの答えで中身を取り除く前に、本人のアーカイブの記録があれば、表示中のこの部屋の返信を初期の状態に戻す
 * （本人の成功では読み込み直さないため。#151 再レビュー ab13afc3 K3）。参加者のままなら取り除かないので何もしない
 */
function resetShownThreadsBeforeForget(
  queryClient: QueryClient,
  verdict: Verdict,
  context: Parameters<typeof resetShownThreadsBeforeOwnArchive>[1],
): void {
  if (verdict !== "participant")
    resetShownThreadsBeforeOwnArchive(queryClient, context);
}

/**
 * 参加者だったと見た後に、参加者でないと確かめられた状態を描いたときの扱い。
 * 手で書いた非参加は、入口への登録・合図・消去の根拠にしない（#151 再レビュー ab13afc3）：書いた側（見張りの確定・退出・S-17 の片付け）が
 * それぞれの根拠で受け持つ。画面がこの答えで登録すると、確かめ直しで取り下げた喪失を登録し直してしまう。
 * この画面の確かめの答えでない手書き（見張りの暫定の非参加など）は表示の保護だけ（displayOnly）にし、参加者として見ていた記録を使い切らない
 * （#151 再レビュー 9baf8eb8 ④：後の実際の取得の答えで決める。使い切ると、後の非参加・404 を見落とし、参加者の答えで期間を進めてしまう）。
 * この画面の確かめが使った答え（その取り直しのデータ・エラーと、確定の後に自分で書いた非参加。own）は、使い切るが登録はしない
 * （確かめの側が、その取り直しの根拠で登録済み。同じ取り直しを別の根拠として確定し直さない。#151 再レビュー 436c94cc ①）。
 * own・displayOnly のどちらも、後の独立した実際の取得の答えは一度受ける（436c94cc ④）
 */
function lossHere(
  lostHere: boolean,
  summaryAnswer: unknown,
  answeredHere: boolean,
): "none" | "fetched" | "own" | "displayOnly" {
  if (!lostHere) return "none";
  if (answeredHere) return "own";
  return isManualSummaryAnswer(summaryAnswer) ? "displayOnly" : "fetched";
}

/** 描いた喪失の扱い（lossHere）ごとに、次の独立した取得の答えを待つか、入口・合図・消去へ進む（喪失なしでは何もしない） */
function settleLossHere(
  loss: ReturnType<typeof lossHere>,
  queryClient: QueryClient,
  target: { userId: string; caseId: string; roomId: string | null },
  reloadRequested: { current: boolean },
  fresh: FreshSummary,
  participantEvidence: LossEvidence | undefined,
  summaryAnswer: unknown,
): void {
  if (loss === "displayOnly" || loss === "own")
    awaitIndependentFetch(queryClient, target, reloadRequested, fresh);
  else if (loss === "fetched") {
    settleLostHere(
      queryClient,
      target,
      reloadRequested,
      participantEvidence,
      summaryAnswer,
    );
    // 描いた喪失を、見張りが受理した参加の証明の後の確かめ直し（重なり）で決めているか、未決で残した：その答えが参加者でも、
    // 後に始めた独立した取得の非参加・404 を見落とさないよう、次の独立した取得の答えを一度受ける（項目56 重大3。同じ答えの描き直しは受けない）
    if (isCaseLossUnsettled(queryClient, target.userId, target.caseId))
      awaitIndependentFetch(queryClient, target, reloadRequested, fresh);
  }
}

/** 参加者として見始めたとき（初めて・喪失の後にまた参加者になったとき）のログインの世代を控える（#151 レビュー5回目 重大1） */
function rememberParticipantLogin(
  login: { current: LossEvidence | undefined },
  seen: boolean,
  isParticipant: boolean,
): void {
  if (isParticipant && (!seen || login.current === undefined))
    login.current = { since: Date.now(), login: captureLoginGeneration() };
}

export function useCaseAccessLoss({
  caseId,
  userId,
  roomId,
  participantRoomId = null,
  isParticipant,
  outsider = !isParticipant,
  archivedSummary = false,
  summaryAnswer,
  onLost,
}: {
  caseId: string;
  userId: string;
  roomId: string | null;
  /**
   * 参加者の概要の部屋の ID（非参加・概要がないときは null）。詳細を受け取れないまま外されても、下書きを消せるように（#340）。
   * 本番の呼び出しは必ず渡す。省くと、詳細の部屋の ID だけで決める
   */
  participantRoomId?: string | null;
  isParticipant: boolean;
  /**
   * 概要が、成功して非参加、または 404 で失敗している（参加者でないことが確かめられた）。概要の取り直しが 5xx・通信の失敗のときは偽（#363）。
   * 本番の呼び出しは必ず渡す。省くと、非参加（!isParticipant）と同じ扱い
   */
  outsider?: boolean;
  /** 概要が archived: true を返している（#151）。中身を取り除き、アーカイブされたと知らせる（資格を失ったのではない） */
  archivedSummary?: boolean;
  /**
   * 画面が描いた概要の答え（成功ならデータ、失敗ならエラーのオブジェクト）。喪失の根拠を、この答えの取得の開始の組で照らす
   * （#151 再レビュー 指摘1）。本番の呼び出しは必ず渡す。省くと、その概要の最後の取得の開始の組
   */
  summaryAnswer?: unknown;
  /** 中身を描かなくなるとき（開いているダイアログを閉じる）。参照が変わらない関数を渡す */
  onLost: () => void;
}) {
  const queryClient = useQueryClient();
  const [unverified, setUnverified] = useState(false);
  // この画面を開いている間に、案件がアーカイブされたと分かった（#151）
  const [archived, setArchived] = useState(false);
  // 同じ参加の期間の中で、確かめ・後片付けを重ねない印（参加者のままの 403 で循環させないため）
  const handling = useRef(false);
  const previousParticipant = useRef(isParticipant);
  // この画面で参加者としての概要を受け取ったか（資格を失ったことの表示・ダイアログを閉じる onLost の条件）。
  // 概要が一時的に失敗しても（5xx・通信の失敗）、資格を失ったとは見なさず、印は残す
  const participantSeen = useRef(isParticipant);
  // 参加者として見始めたときのログインの世代（この画面で見た喪失の合図・下書きの消去の前に照らす。#151 レビュー5回目 重大1）。
  // 別のタブでログインし直した後に、前のセッションで始めた概要の取得の答えが非参加で描かれても、新しいセッションの下書きを消さない
  const participantLogin = useRef<LossEvidence | undefined>(undefined);
  // 片付けを、参加者でないと確かめられた状態に「なったとき」だけ走らせる印。偽から始め、作られた時点で既に確かめられていても1回片付ける
  const previousOutsider = useRef(false);
  // 同じ参加の期間の中で、読み込み直しを1回だけ求める印（(a) の確かめと (b) の効果の両方が喪失を見るため。#338）
  const reloadRequested = useRef(false);
  // 確かめ（S-17）が処理した答え（取り直しのデータ・エラーと、確定の後に自分で書いた非参加。#151 再レビュー 436c94cc ①④）は、
  // 見張りが取得の番号ごとに持つ（550a4bfb ①：画面を開き直して同じ取り直しに合流しても、別の根拠として確定し直さない）。
  // 描いたときは参加者として見ていた記録を使い切るが、登録はしない。後の独立した取得は番号が替わるので一度受ける
  // 確定した喪失をほかのタブへ知らせた印（#341）と、下書きの処理の印は、見張りが利用者・案件ごとに持つ
  // （画面の外の確定・作り直した画面と1回にまとめるため。#339）。この部品では、参加者に戻ったときだけ、参加の期間を進めて外す
  // 最後に分かった、この案件の部屋の ID（#340）。喪失の片付けで詳細が消え、非参加の概要には部屋の ID がないため、消す前に覚えておく
  const knownRoomId = useRef<string | null>(null);
  // この部品が開いてから取得で届いた概要の答えと、その答えを待つ初回の確定（#339）
  const freshSummary = useRef<FreshSummary>({ answer: null, pending: null });
  // 答えを控える購読は、下の効果より先に設ける。画面を外したとき・案件や利用者が替わったときに外し、待ちも捨てる
  useEffect(
    () =>
      watchFreshSummary(
        queryClient,
        caseKeys.summary(userId, caseId),
        freshSummary.current,
      ),
    [queryClient, userId, caseId],
  );

  // 印を外すのは、参加者に戻ったと分かったときだけ（詳細の取得の成功では外さない：参加者のままの 403 で循環するため）
  // 概要で参加者でないことが確かめられたら（成功して非参加・404）、この画面で参加者だったかに関わらず、参加者だけの中身
  // （forgetCaseContent の対象）を取り除く（149-C・#323・#363）。一覧は、参加者だったと見ていたかで扱いを分ける（下の分岐）。
  // 参加者だった記録を作り直しをまたいで持たない：離れている間に概要が非参加に置き換わると、記録が残らないため（#363）。
  // 5xx・通信の失敗（outsider が偽）では片付けない（#363 AC-1）。
  // 拒否を契機にする確かめ（下の担当の登録）は概要が既に非参加だと動かないため、ここで受ける。
  // この効果は、それらの部品が外れた後に走るため、拒否を契機にした片付けの後に部品が作り直したキーも、ここで消える
  useEffect(() => {
    // 片付けより前に覚える（片付けの後の描画では、どちらも null になりうる）
    knownRoomId.current = roomId ?? participantRoomId ?? knownRoomId.current;
    if (isParticipant && !previousParticipant.current) {
      handling.current = false;
      reloadRequested.current = false;
      startCaseParticipationPeriod(
        queryClient,
        userId,
        caseId,
        evidenceOfSummaryAnswer(summaryAnswer),
      );
      freshSummary.current.pending = null;
    }
    rememberParticipantLogin(
      participantLogin,
      participantSeen.current,
      isParticipant,
    );
    if (isParticipant) participantSeen.current = true;
    const wasParticipant = participantSeen.current;
    const loss = lossHere(
      outsider && wasParticipant,
      summaryAnswer,
      isSummaryAnswerSettled(queryClient, userId, caseId, summaryAnswer),
    );
    if (loss !== "none") {
      if (loss !== "displayOnly") participantSeen.current = false;
      onLost();
    }
    const becameOutsider = outsider && !previousOutsider.current;
    // 初回の非参加・404 でも、その案件の部屋・スレッドの取得の実績があれば確定する（#339。C-210）。
    // 実績の判定と部屋の ID の読み取りは、片付けより前（片付けで返信・一覧の行が消えるため。N-3）
    const evidenceRoomId = confirmedByEvidence(
      queryClient,
      userId,
      caseId,
      becameOutsider && !wasParticipant,
    );
    if (becameOutsider)
      forgetAsOutsider(queryClient, userId, caseId, roomId, wasParticipant);
    if (evidenceRoomId !== undefined) {
      knownRoomId.current ??= evidenceRoomId;
      confirmFirstOutsider(
        queryClient,
        userId,
        caseId,
        knownRoomId.current,
        reloadRequested,
        freshSummary.current,
      );
    }
    previousOutsider.current = outsider;
    // 表示の保護だけの非参加の後に参加者の答えが届いても、参加の期間を進めない（進めると、取り下げを待つ確かめ直しの答えが捨てられる）
    if (loss !== "displayOnly") previousParticipant.current = isParticipant;
    settleLossHere(
      loss,
      queryClient,
      { userId, caseId, roomId: knownRoomId.current },
      reloadRequested,
      freshSummary.current,
      participantLogin.current,
      summaryAnswer,
    );
  }, [
    isParticipant,
    outsider,
    onLost,
    queryClient,
    userId,
    caseId,
    roomId,
    participantRoomId,
    summaryAnswer,
  ]);

  // 概要が archived を返した（#151）：中身と一覧の行を取り除き、開いているダイアログを閉じて知らせる。
  // 資格を失ったのではないので、読み込み直し・合図・下書きの消去はしない
  useEffect(() => {
    if (!archivedSummary) return;
    void forgetArchivedCase(
      queryClient,
      userId,
      caseId,
      roomId ?? participantRoomId ?? knownRoomId.current,
    );
    onLost();
  }, [
    archivedSummary,
    queryClient,
    userId,
    caseId,
    roomId,
    participantRoomId,
    onLost,
  ]);

  // 画面を離れた後に届いた結果で、表示（状態・ダイアログ）や、移動先の部屋・スレッドのキャッシュに触れないため
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const settle = useRef<
    (verdict: Verdict, retried: boolean, context: VerificationContext) => void
  >(() => undefined);
  useEffect(() => {
    const confirmLoss = (period: number, evidence: LossEvidence) =>
      confirmLossOnce(
        queryClient,
        userId,
        caseId,
        knownRoomId.current,
        period,
        evidence,
      );
    const markSettled = (answer: unknown) =>
      markSummaryAnswerSettled(queryClient, userId, caseId, answer);
    const writtenSummary = () =>
      queryClient.getQueryData(caseKeys.summary(userId, caseId));
    // いまの期間の喪失として扱える答えにだけ、処理済みの印を付ける（期間の更新で捨てる古い答えに、新しい期間の印を先に付けない。
    // 期間の更新の前に始めた新しい拒否は、見張りが新しい期間へ引き継ぐ。#151 再レビュー 1f93afbd ④-2）
    const markSettledIfAccepted = (
      period: number,
      evidenceId: number | undefined,
      answer: unknown,
      verdict: "lost" | "notFound",
    ) => {
      if (
        acceptedLossPeriod(queryClient, userId, caseId, period, evidenceId) ===
        null
      )
        return;
      markSettled(answer);
      if (verdict === "lost") markSettled(writtenSummary());
    };
    const noteUnresolved = (period: number, evidence: LossEvidence) =>
      noteUnresolvedDenial(queryClient, {
        userId,
        caseId,
        roomId: knownRoomId.current,
        period,
        login: evidence.login,
        since: evidence.since,
        evidenceId: evidence.id,
      });
    // 確かめの答えの前に画面を離れていたとき
    const settleAfterLeave = (
      verdict: Verdict,
      {
        period,
        login,
        since,
        answer,
        evidenceId,
      }: Omit<VerificationContext, "route">,
    ) => {
      // 非参加・404・確かめられないときは、元の案件の中身を取り除く（戻ったときに古い内容を出さない。AC-2）。部屋の分も、ほかの機能のキャッシュに残りうる（#323）。
      // スレッドは、移動先のものを巻き込まないよう、この部屋のものだけ（"room"）
      if (verdict === "lost")
        void forgetCaseAfterLeave(queryClient, userId, caseId, roomId, "room");
      else if (verdict !== "participant")
        void forgetCaseContent(queryClient, userId, caseId, roomId, "room");
      // 確かめの応答の前に画面を離れていても、読み込み直す（利用者の決定 2026-11-21）。同じ案件の画面が作り直されて表示中でも呼ぶ
      // （その画面に新しい拒否が届くとは限らない）。重なった要求は、入口が同じ持ち主の待機に合流する（#338）
      if (verdict !== "participant")
        requestReloadOnce(reloadRequested, queryClient, userId, caseId, login);
      // 確かめられない（unverified）ときは、参加者のままかもしれないので消さない（利用者の決定 2026-11-22 の Q2）。
      // 確かめ直しの最中なら、未解決の競合として合流させる（1f93afbd ④-2）
      if (verdict === "unverified")
        noteUnresolved(period, { login, since, id: evidenceId });
      if (verdict !== "lost" && verdict !== "notFound") return;
      // 画面を離れた後の処理も、開き直した画面が同じ取り直しの答えを描いたときに確定し直さないよう控える（550a4bfb ①）
      markSettledIfAccepted(period, evidenceId, answer, verdict);
      confirmLoss(period, { login, since, id: evidenceId });
    };
    // アーカイブされた案件：資格を失ったのではないので、読み込み直し・下書きの消去・喪失の確定はしない。
    // 中身（詳細・TODO・添付・メッセージなど）と一覧の行だけを取り除き、開いているダイアログを閉じて知らせる（#151。AC-5）
    const settleArchived = () => {
      void forgetArchivedCase(
        queryClient,
        userId,
        caseId,
        roomId ?? participantRoomId ?? knownRoomId.current,
      );
      if (!mounted.current) return;
      onLost();
      setUnverified(false);
      setArchived(true);
    };
    const settleLoss: typeof settle.current = (
      verdict,
      retried,
      { period, route, login, since, answer, evidenceId },
    ) => {
      // 文書ごと読み込み直すので、片付け・読み込み直しの予約・合図・下書きの消去・表示の切り替えをしない
      if (verdict === "switched") return;
      // 一覧の行の消失からの確かめは、確定したときだけ動く（次のきっかけを受けられるよう、印も立てない）
      if (
        route === "list" &&
        (verdict === "unverified" || verdict === "participant")
      )
        return;
      resetShownThreadsBeforeForget(queryClient, verdict, {
        userId,
        caseId,
        roomId,
        login,
      });
      if (!mounted.current) {
        settleAfterLeave(verdict, {
          period,
          login,
          since,
          answer,
          evidenceId,
        });
        return;
      }
      if (verdict === "participant") {
        // 通常の確かめで参加者のままなら、印を残す（参加者のままの 403 が続いても、確かめを重ねない）
        if (retried) handling.current = false;
        setUnverified(false);
        return;
      }
      onLost();
      if (verdict === "lost") {
        setUnverified(false);
        void forgetCaseAfterLeave(queryClient, userId, caseId, roomId);
        // 確定の後に自分で書いた非参加も、この確かめの答えとして控える
        markSettledIfAccepted(period, evidenceId, answer, "lost");
        requestReloadOnce(reloadRequested, queryClient, userId, caseId, login);
        confirmLoss(period, { login, since, id: evidenceId });
        return;
      }
      // 概要は書き換えない：404 は既存の概要の失敗の表示に、確かめられないときは unverified の表示に任せる
      setUnverified(verdict === "unverified");
      void forgetCaseContent(queryClient, userId, caseId, roomId);
      requestReloadOnce(reloadRequested, queryClient, userId, caseId, login);
      if (verdict === "notFound") {
        markSettledIfAccepted(period, evidenceId, answer, "notFound");
        confirmLoss(period, { login, since, id: evidenceId });
      } else noteUnresolved(period, { login, since, id: evidenceId });
    };
    settle.current = (verdict, retried, context) =>
      verdict === "archived"
        ? settleArchived()
        : settleLoss(verdict, retried, context);
  }, [queryClient, userId, caseId, roomId, participantRoomId, onLost]);

  // 見張りを冪等に設け（main.tsx の登録が無い画面のテストでも動くように）、この画面を、利用者・案件の担当として登録する
  useEffect(() => installCaseAccessLossMonitor(queryClient), [queryClient]);
  useEffect(() => {
    const summaryKey = caseKeys.summary(userId, caseId);
    return registerCaseAccessLossHandler(queryClient, {
      userId,
      caseId,
      // 画面の外で確定するとき（見張りの片付け）も、詳細が消えた後の部屋の ID を失わない
      roomId: roomId ?? participantRoomId ?? knownRoomId.current,
      onDenied: (route) => {
        if (handling.current) return;
        // 本人の退出の後片付けで、既に非参加になっている：確かめ直さない（退出の既存の動きのまま）
        if (
          queryClient.getQueryData<CaseSummary>(summaryKey)?.isParticipant !==
          true
        )
          return;
        // 同じ利用者・案件の確かめは1つ（始めた側が、画面を離れた後も最後まで処理する）
        // 進行中なら、中身の拒否の経路だけを引き継ぐ
        const verification = claimCaseVerification(
          queryClient,
          userId,
          caseId,
          route,
        );
        if (verification === null) return;
        // 中身の拒否の確かめの間と、参加者のままと分かった後は、拒否で確かめを重ねない（行の消失は印を立てない）
        if (route === "content") handling.current = true;
        // 答えの後の処理の想定外の例外も、印を外したうえで標準の報告に渡す（未処理の拒否にしない）
        startVerificationRefetch(queryClient, userId, caseId, route)
          .then(({ verdict, context }) => {
            if (verification.route === "content") handling.current = true;
            settle.current(verdict, false, {
              ...context,
              route: verification.route,
            });
          })
          .finally(verification.release)
          .catch((error: unknown) => reportError(error));
      },
    });
  }, [queryClient, userId, caseId, roomId, participantRoomId]);

  return {
    unverified: unverified && !archivedSummary,
    archived: archived || archivedSummary,
    // 手動の再試行も、自動の確かめと同じ扱い（#151 再レビュー 4878420a）：始めるときの世代の取得の想定外の例外は1回だけ報告して
    // 見分けられない根拠として続け、答えの後の処理の例外も標準の報告に渡す（次の再試行を押せる状態を保つ）
    // 同じ利用者・案件の確かめが進行中なら重ねない（再試行の二度押しで、同じ取り直しの答えを二つの確かめが別々の根拠で扱わない。
    // #151 再レビュー 1f93afbd ①）
    retry() {
      const verification = claimCaseVerification(
        queryClient,
        userId,
        caseId,
        "content",
      );
      if (verification === null) return;
      startVerificationRefetch(queryClient, userId, caseId, "content")
        .then(({ verdict, context }) => {
          settle.current(verdict, true, context);
        })
        .finally(verification.release)
        .catch((error: unknown) => reportError(error));
    },
  };
}
