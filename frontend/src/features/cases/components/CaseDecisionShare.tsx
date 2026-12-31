// 案件のスレッドの返信から、決定事項を案件全体へ共有する（#561。5-2 AC-10〜AC-15、画面 S-07）。
// スレッド（features/messages の ThreadReplies）が返信の行ごとに renderCaseDecisionShare を呼ぶ。案件の部屋（caseId あり）で、
// 参加中で書き込める（writable）未削除の返信だけに「案件全体に共有」を出す。認可はサーバーの部屋への投稿（POST /api/rooms/:roomId/messages）が行う。
// 確認画面は開いた時点の利用者・案件・部屋・返信・本文を固定して持つ（後から元の返信が編集されても、決定文は変わらない）。
// 共有先は案件の概要（件名・案件番号）を文字で出し、変える入力欄は置かない。送るのは既存の部屋への通常の投稿1件で、メンション・添付は付けない。
// 送る前の確かめ：確認画面を開くたびに、画面の概要とは別のキャッシュで概要を取る（useDecisionShareCheck）。最新の確かめが成功するまで送れず、
//   失敗したら「確かめ直す」を出す（画面の概要を失敗にしないため、S-17 の入力中の内容を失わない）。
//   開いている間に、返信の取得（または S-17 の概要）で書き込めなくなったと分かったら、その時点で送れなくし、確かめ直して理由を出す。
//   確かめで非参加・404・403 と分かったら、既存の資格の喪失の確定の入口（settleVerifiedCaseAccess）に渡し、背後のスレッド・一覧の行もその時点で片付ける。
//   確定には、その確かめを始めた時点の利用者の世代と参加の期間を組にして渡す（答えを待つ間に参加者に戻った・利用者が替わったなら、古い答えで片付けず、確かめ直しを案内する）。
// 失敗の扱い：自動で再送しない。応答なし・5xx は成否不明として確かめ方を案内し、部屋の一覧を取り直す。409 は理由を出して送れなくする。
// 送信の 403・404 は資格を失ったとみなし、共有先と決定文を隠す（スレッドを取り直し、確かめ直した答えで上の確定に進む）。
// 確認画面は、読み上げの領域（返信一覧の role=log など）の一番外側の親に出す（入力ごとの残りの文字数を新着として読み上げさせない）。
//   document.body には出さない：資格の喪失・ページの復元の確かめの間に画面を隠す境界（AccessLossBoundary）の包みの外に出て、隠れなくなるため。
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { MESSAGE_BODY_MAX_LENGTH } from "../../../../../shared/message-rules";
import { captureLoginGeneration, useSignedInUserId } from "../../auth";
import { useLeaveGuard } from "../../leave-guard";
import {
  messageKeys,
  usePostMessage,
  type RoomMessage,
  type ThreadReplyActionContext,
} from "../../messages";
import {
  currentLossPeriod,
  currentUserGeneration,
  settleVerifiedCaseAccess,
  stillCurrent,
  type VerifiedCaseAccessVerdict,
} from "../case-access-loss-monitor";
import { describeError, isApiError } from "../describe-error";
import {
  buildDecisionShareBody,
  decisionShareProblem,
  decisionShareThreadUrl,
} from "../decision-share";
import { useDecisionShareCheck } from "../hooks/useCases";

const TITLE = "決定事項を案件全体に共有";
const NOTE =
  "あなたの名前で、この案件のやり取りに新しく投稿します。元の返信を後から編集・削除しても、共有した内容は変わりません。添付ファイル・リアクション・メンションの通知は引き継ぎません。";
const SHARED_TEXT = "案件全体に共有しました";
const LOST_TEXT = "この案件に投稿できなくなったため、共有を中止しました";
const CLOSED_TEXT = "終了した案件のため、共有できません";
const DELETED_TEXT = "元の返信が削除されたため、共有できません";
const NOT_WRITABLE_TEXT =
  "この案件のやり取りに今は投稿できないため、共有できません";
const STALE_TEXT =
  "確かめている間に参加の状態が変わりました。確かめ直してください";
/** 新着を読み上げる領域（明示の aria-live と、暗黙に持つ役割） */
const LIVE_REGION =
  '[aria-live],[role="log"],[role="status"],[role="alert"],[role="marquee"],[role="timer"]';
const UNKNOWN_TEXT =
  "共有できたか確認できませんでした。案件のやり取りで投稿されたかを確かめてから、必要ならもう一度共有してください";

/** 確認画面を開いた時点で固定する値 */
type ShareSession = {
  userId: string;
  caseId: string;
  roomId: string;
  parentMessageId: string;
  replyId: string;
  initialDecision: string;
  threadUrl: string;
  /** 確かめのキャッシュのキー（開くたびに替える） */
  opened: number;
  /** 確認画面を出す先（読み上げの領域の外。null ならその場に出す） */
  host: HTMLElement | null;
};

/**
 * 確かめを始めた時点の利用者の世代と参加の期間（答えと組にして、資格の喪失の確定に渡す）。
 * since・login は、確定が合図・下書きの消去の直前に照らす根拠の時刻とログインの世代（#151。別のタブでログインし直した後や、根拠より後の下書きを消さない）
 */
type CheckStart = {
  generation: number;
  period: number;
  since: number;
  login: string | null;
};

/** 確認画面を開くたびに進める番号（確かめのキャッシュを、前に開いたときと分ける） */
let lastOpened = 0;

/** 確認画面を出す先：押した要素を囲む読み上げの領域のうち、一番外側のものの親。囲む領域がなければ null */
function dialogHost(from: Element): HTMLElement | null {
  let outermost: Element | null = null;
  for (
    let region = from.parentElement?.closest(LIVE_REGION) ?? null;
    region !== null;
    region = region.parentElement?.closest(LIVE_REGION) ?? null
  )
    outermost = region;
  return outermost?.parentElement ?? null;
}

type Failure =
  | { kind: "lost" }
  | { kind: "blocked"; message: string }
  | { kind: "unknown" }
  | { kind: "retryable"; message: string };

function classifyFailure(error: unknown): Failure {
  if (!isApiError(error) || error.status === 0 || error.status >= 500)
    return { kind: "unknown" };
  if (error.status === 403 || error.status === 404) return { kind: "lost" };
  if (error.status === 409)
    return { kind: "blocked", message: describeError(error) };
  return { kind: "retryable", message: describeError(error) };
}

export function renderCaseDecisionShare(
  context: ThreadReplyActionContext,
): ReactNode {
  if (context.caseId === null) return null;
  return <CaseDecisionShare {...context} caseId={context.caseId} />;
}

/** 案件の画面（S-17）の概要で終了と分かった案件。返信の取得の答えが古いまま書き込めると言っていても、入口と送信を止める */
export function renderClosedCaseDecisionShare(
  context: ThreadReplyActionContext,
): ReactNode {
  return renderCaseDecisionShare({ ...context, writable: false });
}

function CaseDecisionShare({
  reply,
  parentMessageId,
  roomId,
  caseId,
  writable,
}: ThreadReplyActionContext & { caseId: string }) {
  const userId = useSignedInUserId();
  const [session, setSession] = useState<ShareSession | null>(null);
  const [shared, setShared] = useState(false);
  // 利用者が替わったら、前の利用者の確認画面を残さない（画面の側でも作り直すが、重ねて守る）
  if (session !== null && session.userId !== userId) setSession(null);
  const canStart =
    writable &&
    userId !== undefined &&
    !reply.deleted &&
    reply.body !== null &&
    reply.roomId === roomId;

  function open(opener: Element) {
    if (!canStart || reply.body === null) return;
    setShared(false);
    setSession({
      userId,
      caseId,
      roomId,
      parentMessageId,
      replyId: reply.id,
      initialDecision: reply.body,
      threadUrl: decisionShareThreadUrl(window.location.origin, {
        caseId,
        parentMessageId,
        replyId: reply.id,
      }),
      opened: (lastOpened += 1),
      host: dialogHost(opener),
    });
  }

  return (
    <>
      {canStart && (
        <Button
          variant="ghost"
          aria-label={`${reply.author.displayName}の返信を案件全体に共有`}
          onClick={(event) => open(event.currentTarget)}
        >
          案件全体に共有
        </Button>
      )}
      {shared && <p role="status">{SHARED_TEXT}</p>}
      {session !== null && (
        <DecisionShareDialog
          session={session}
          source={reply}
          writable={writable}
          onClose={() => setSession(null)}
          onShared={() => {
            setSession(null);
            setShared(true);
          }}
        />
      )}
    </>
  );
}

type ShareCheck = ReturnType<typeof useDecisionShareCheck<CheckStart>>;

/** 確かめの失敗の元の失敗（API の失敗など） */
const checkFailure = (check: ShareCheck): unknown => check.error?.failure;

/** 確かめの答えのうち、資格の喪失の確定に渡すもの（非参加・404・403）。取得の途中・ほかの失敗（5xx・通信）は喪失と決めない */
function lossVerdict(check: ShareCheck): VerifiedCaseAccessVerdict | null {
  if (check.isFetching) return null;
  if (check.status === "success")
    return check.data.summary.isParticipant ? null : "lost";
  const failure = checkFailure(check);
  if (!isApiError(failure)) return null;
  if (failure.status === 404) return "notFound";
  return failure.status === 403 ? "forbidden" : null;
}

/** いまの答え（成功か失敗の、新しいほう）を取りに行った時点の値 */
function startOfAnswer(check: ShareCheck): CheckStart | undefined {
  return check.status === "success" ? check.data.start : check.error?.start;
}

/**
 * 確かめが、案件の片付け（資格の喪失・アーカイブ。useCaseWrites の forgetDecisionShareChecks）で初期の状態に戻され、取り直されないままか。
 * この確かめは画面を開くと必ず取りに行き、無効にもしないので、値も失敗もないまま通信していない状態になるのは片付けの後だけ（#551 レビュー1回目 軽微1）
 */
function isCheckForgotten(check: ShareCheck): boolean {
  return check.status === "pending" && check.fetchStatus === "idle";
}

/**
 * 共有先と決定文を出してよいか。確かめで、今も参加者で、同じ部屋の案件だと確かめられないときは出さない。
 * 確かめが片付けで捨てられたときも、中止として扱う（喪失の確定は片付けた側が行うので、ここから新しい確定・取り直しはしない）
 */
function isShareLost(
  failure: Failure | null,
  check: ShareCheck,
  roomId: string,
): boolean {
  if (failure?.kind === "lost") return true;
  if (isCheckForgotten(check)) return true;
  const denied = checkFailure(check);
  if (isApiError(denied) && [403, 404].includes(denied.status)) return true;
  const target = check.data?.summary;
  return (
    target !== undefined &&
    (!target.isParticipant || target.channelId !== roomId)
  );
}

/** 送れない理由（元の返信の削除・案件の終了・書き込めなくなった・送信の 409） */
function shareBlockedReason(
  source: RoomMessage,
  check: ShareCheck,
  writable: boolean,
  failure: Failure | null,
): string | null {
  if (source.deleted) return DELETED_TEXT;
  if (check.data?.summary.status === "closed") return CLOSED_TEXT;
  if (!writable) return NOT_WRITABLE_TEXT;
  return failure?.kind === "blocked" ? failure.message : null;
}

function ShareDestination({ check }: { check: ShareCheck }) {
  const target = check.data?.summary;
  return (
    <>
      <p className="text-sm font-bold">共有先</p>
      {check.isError ? (
        <Alert tone="error" role="alert">
          共有先の案件を確かめられませんでした。
          {describeError(checkFailure(check))}
          <Button
            variant="secondary"
            disabled={check.isFetching}
            onClick={() => void check.refetch()}
          >
            確かめ直す
          </Button>
        </Alert>
      ) : target !== undefined ? (
        <>
          <p className="font-bold">{`${target.caseNumber}　${target.title}`}</p>
          <p className="mb-4 text-xs text-text-muted">
            共有先は元の案件に決まっていて、変更できません
          </p>
        </>
      ) : (
        <p role="status">共有先を確かめています</p>
      )}
    </>
  );
}

/**
 * 確かめで資格の喪失（非参加・404・403）と分かったら、既存の確定の入口へ、答えごとに1回だけ渡す（背後のスレッド・一覧の行・下書きの片付けと、
 * 読み込み直し）。確かめは開いた後に取ったものだけなので、古いキャッシュで確定しない。
 * 確定には、その答えを取りに行った時点の利用者の世代・参加の期間を渡す。答えを待つ間に参加者に戻った・利用者が替わったなら、
 * 古い答えとして確定に渡さず、真を返す（確かめ直しを案内する）
 */
function useSettleShareLoss(session: ShareSession, check: ShareCheck): boolean {
  const queryClient = useQueryClient();
  const verdict = lossVerdict(check);
  const start = startOfAnswer(check);
  const context =
    verdict === null || start === undefined
      ? null
      : {
          userId: session.userId,
          caseId: session.caseId,
          roomId: session.roomId,
          ...start,
        };
  const stale = context !== null && !stillCurrent(queryClient, context);
  const handled = useRef<CheckStart | null>(null);
  useEffect(() => {
    if (verdict === null || context === null || stale) return;
    // 同じ答え（同じ開始の値）を2回渡さない
    if (handled.current === start) return;
    handled.current = start ?? null;
    // 確定は、本人のアーカイブの結果を待つときに Promise を返す（#151）。この画面は結果を使わないが、失敗は標準の報告へ渡す。
    // 呼び出しの中で同期に出た例外は、ここで受け止めず、既存の境界に任せる
    const settled = settleVerifiedCaseAccess(queryClient, context, verdict);
    void Promise.resolve(settled).catch((error: unknown) => reportError(error));
  });
  return stale;
}

/** 開いている間に書き込めなくなったと分かったら、確かめ直して理由（終了など）を出す */
function useRecheckWhenBlocked(writable: boolean, check: ShareCheck) {
  const { refetch } = check;
  useEffect(() => {
    if (!writable) void refetch();
  }, [writable, refetch]);
}

/** 共有を中止したときの表示。古い答えだったときは、中止ではなく確かめ直しを案内する */
function ShareLostNotice({
  stale,
  rechecking,
  onRecheck,
  onClose,
}: {
  stale: boolean;
  rechecking: boolean;
  onRecheck: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <Alert tone={stale ? "warning" : "error"} role="alert">
        {stale ? STALE_TEXT : LOST_TEXT}
      </Alert>
      <div className="flex gap-2">
        {stale && (
          <Button variant="secondary" disabled={rechecking} onClick={onRecheck}>
            確かめ直す
          </Button>
        )}
        <Button variant="secondary" onClick={onClose}>
          閉じる
        </Button>
      </div>
    </>
  );
}

function ShareNotices({
  blockedReason,
  failure,
}: {
  blockedReason: string | null;
  failure: Failure | null;
}) {
  return (
    <>
      {blockedReason !== null && (
        <Alert tone="warning" role="alert">
          {blockedReason}
        </Alert>
      )}
      {failure?.kind === "unknown" && (
        <Alert tone="error" role="alert">
          {UNKNOWN_TEXT}
        </Alert>
      )}
      {failure?.kind === "retryable" && (
        <Alert tone="error" role="alert">
          {failure.message}
        </Alert>
      )}
    </>
  );
}

/** 共有の送信。同じ操作で続けて押されても送るのは1回だけにし、失敗を分類して返す（自動で再送しない） */
function useShareSubmit(
  session: ShareSession,
  check: ShareCheck,
  onShared: () => void,
) {
  const queryClient = useQueryClient();
  const post = usePostMessage(session.roomId);
  const sending = useRef(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  // 画面の概要ではなく、確認画面の確かめを取り直す（一時的な失敗で、案件の画面を失敗にしない）
  function refetchAccess() {
    void check.refetch();
    void queryClient.invalidateQueries({
      queryKey: messageKeys.thread(session.parentMessageId),
    });
  }

  function handleError(error: unknown) {
    const next = classifyFailure(error);
    setFailure(next);
    // 成否が分からないときは、案件のやり取りの一覧を取り直し、投稿の有無を確かめられるようにする
    if (next.kind === "unknown")
      void queryClient.invalidateQueries({
        queryKey: messageKeys.room(session.roomId),
      });
    if (next.kind === "lost" || next.kind === "blocked") refetchAccess();
  }

  function submit(body: string) {
    // 送信中の表示が描かれる前の2回目も止める
    if (sending.current) return;
    sending.current = true;
    setFailure(null);
    // 守りを通った押下ごとに1つの操作の番号（#564）。同じ要求が通信の途中で再び届いても、サーバーは投稿を1件にする。
    // 成否不明の後の押し直し・確認画面の開き直しは、別の番号（本人の改めての共有）
    post.mutate(
      { body, mentions: [], decisionShareKey: crypto.randomUUID() },
      {
        onSuccess: onShared,
        onError: handleError,
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  }

  return {
    submit,
    failure,
    pending: post.isPending,
    busy: () => sending.current,
  };
}

function DecisionShareDialog({
  session,
  source,
  writable,
  onClose,
  onShared,
}: {
  session: ShareSession;
  /** 元の返信の今の状態（削除済みになったかを見るだけ。本文は開いた時点のものを使う） */
  source: RoomMessage;
  /** 今も書き込めるか（返信の取得の答え。S-17 では、画面の概要の終了も含む） */
  writable: boolean;
  onClose: () => void;
  onShared: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const decisionRef = useRef<HTMLTextAreaElement>(null);
  const queryClient = useQueryClient();
  const check = useDecisionShareCheck<CheckStart>(
    session.userId,
    session.caseId,
    session.opened,
    () => ({
      generation: currentUserGeneration(queryClient),
      period: currentLossPeriod(queryClient, session.userId, session.caseId),
      since: Date.now(),
      login: captureLoginGeneration(),
    }),
  );
  const share = useShareSubmit(session, check, onShared);
  const [decision, setDecision] = useState(session.initialDecision);
  const stale = useSettleShareLoss(session, check);
  useRecheckWhenBlocked(writable, check);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    // 外れるときに閉じて、開いた元のボタンへフォーカスを戻す
    return () => dialog?.close();
  }, []);

  const lost = isShareLost(share.failure, check, session.roomId);
  const blockedReason = shareBlockedReason(
    source,
    check,
    writable,
    share.failure,
  );
  const problem = decisionShareProblem(decision, session.threadUrl);
  const body = buildDecisionShareBody(decision, session.threadUrl);
  // 最新の確かめが成功していて、取り直しの途中でもないときだけ送れる
  const canSubmit =
    !lost &&
    check.status === "success" &&
    !check.isFetching &&
    blockedReason === null &&
    problem === null &&
    !share.pending;

  useLeaveGuard({
    isDirty: !lost && decision !== session.initialDecision,
    busy: share.busy,
    onDiscard: onClose,
    focus: () => decisionRef.current?.focus(),
  });

  const dialog = (
    <dialog
      ref={dialogRef}
      aria-label={TITLE}
      onCancel={(event) => {
        event.preventDefault();
        if (!share.pending) onClose();
      }}
      className="w-full max-w-lg rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <section>
        <h2 className="mb-4 text-xl font-bold">{TITLE}</h2>
        {lost ? (
          <ShareLostNotice
            stale={stale}
            rechecking={check.isFetching}
            onRecheck={() => void check.refetch()}
            onClose={onClose}
          />
        ) : (
          <>
            <ShareDestination check={check} />
            <TextAreaField
              ref={decisionRef}
              label="決定文"
              value={decision}
              onChange={(event) => setDecision(event.target.value)}
              disabled={share.pending}
              hint={`投稿は「【決定事項】」・決定文・「元のスレッドを開く」のリンクの順になります。見出しとリンクを含めて残り${MESSAGE_BODY_MAX_LENGTH - body.length}文字`}
              error={problem ?? undefined}
            />
            <p className="mb-4 text-sm">{NOTE}</p>
            <ShareNotices
              blockedReason={blockedReason}
              failure={share.failure}
            />
            <div className="flex gap-2">
              <Button
                disabled={!canSubmit}
                onClick={() => {
                  if (canSubmit) share.submit(body);
                }}
              >
                共有する
              </Button>
              <Button
                variant="secondary"
                disabled={share.pending}
                onClick={onClose}
              >
                キャンセル
              </Button>
            </div>
          </>
        )}
      </section>
    </dialog>
  );
  return session.host === null ? dialog : createPortal(dialog, session.host);
}
