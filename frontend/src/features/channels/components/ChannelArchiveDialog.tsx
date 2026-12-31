// チャンネルのアーカイブの確認（#143。EP-2-37。S-05 の「⋯」、のちに S-39・S-38 からも開く）。
// 理由は任意で 500 文字まで（V-48。規則は shared/channel-name-rules.ts）。「アーカイブ」→ 再認証（S-26）→ 送る。
// 409（ほかの操作が先に確定した）は文を出して、詳細を取り直す。
// #501（C-239）：書き込み中の人がいれば人数を出し、「待つ」か「そのまま進む」を選ばせる。待って0人になっても自動では送らず、
// 操作した人が「アーカイブ」で確定する（本人回答 2026-12-24）。人数の取得は呼び出し元が渡し（S-05・S-39 は
// ConnectedChannelArchiveDialog が GET /api/channels/:channelId/composers につなぐ）、渡さなければ従来どおり確定する。
// 0人の表示で「アーカイブ」として押した確定は、送る前に入力が始まったら止めて選び直させる（本人回答 2026-12-24 19時台・
// 2026-12-26。待った後・止めた後・最初からの0人のどれも同じ）。「そのまま進む」と未接続のときの確定、送り始めた確定は止めない。
// 送る直前の確認（beforeSend）を渡されたら、再認証の後に人数を取り直してから送る。取得の失敗のときは「もう一度読み込む」でやり直せる。
import type { MutationMeta } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  ARCHIVE_REASON_MAX_LENGTH,
  archiveReasonSchema,
} from "../../../../../shared/channel-name-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { linkAbort } from "../../management-access";
import { describeManageError, isApiError } from "../describe-error";
import {
  useArchiveChannel,
  useRefetchChannelDetail,
} from "../hooks/useManageChannel";
import { isConflictError } from "../../../services/api-client";

/**
 * 書き込み中の人数の取得状態（#501）。取得は呼び出し元（hooks/useArchiveComposers.ts）が行い、この画面は受け取る形だけを決める。
 * 人数以外（誰が・何を書いているか）は受け取らない。
 * 要求の順は、チャンネルごとに増える要求番号で伝える。issuedSeq はその時点で最後に発行した要求、
 * seq はその結果を返した要求。時刻では同じミリ秒・逆順の到着・待つ前に出した要求の遅着を区別できないため、
 * 並びの判定には番号だけを使う。fetchedAt は取得した時刻（エポックからのミリ秒）で、判定には使わない。
 */
export type ArchiveComposerCount =
  | { channelId: string; status: "loading"; issuedSeq: number }
  | {
      channelId: string;
      status: "error";
      seq: number;
      issuedSeq: number;
      fetchedAt: number;
    }
  | {
      channelId: string;
      status: "success";
      count: number;
      seq: number;
      issuedSeq: number;
      fetchedAt: number;
    };

type ComposerResult = Exclude<ArchiveComposerCount, { status: "loading" }>;

/**
 * 人数の取得結果を、描画を待たずに、受信した時点で同期に知らせる購読（#501 段1）。戻り値で解除する。
 * 描画用の composers とは別の入口で、描画が遅れている間に認証が成功しても、送る前の確定を止めるために使う
 */
export type ArchiveComposerSubscribe = (
  listener: (received: ArchiveComposerCount) => void,
) => () => void;

type DialogProps = {
  channelId: string;
  channelName: string;
  version: number;
  onClose: () => void;
  onArchived: () => void;
  /** サーバーが資格・対象を理由に拒否した（S-39 が資格と対象を確かめる） */
  onForbidden?: () => void;
  /** 画面の資格を失ったら、送る前の再認証を中止する */
  abortSignal?: AbortSignal;
  meta?: MutationMeta;
  /** 書き込み中の人数。初めから渡さなければ（取得に未接続）人数を出さず、従来どおり「アーカイブ」で確定する */
  composers?: ArchiveComposerCount;
  /** 受信した時点の購読。渡さなければ、再入力は描画で届いた composers だけで検知する */
  subscribeComposers?: ArchiveComposerSubscribe;
  /** 人数の取得のやり直し。渡したときだけ、取得の失敗に「もう一度読み込む」を出す */
  onRetryComposers?: () => void;
  /**
   * 確定を押した（再認証の前）。人数の取得の側が、この確定の間に起きた拒否・本人の変化・画面の保護を控える。
   * 鍵は押した回の中止の合図（commitSend・onSendFailed で同じ確定を指す）
   */
  onConfirmStart?: (key: AbortSignal) => void;
  /**
   * 再認証の後、送る直前の確認（人数の取り直し）。結果は購読で届き、再入力なら送る前に止める。
   * 失敗すれば送らず、失敗の文を出す。人数の取得での拒否を各画面の確かめへ渡すのは、取得の側（1回だけ）で、この画面は渡さない
   */
  beforeSend?: (signal: AbortSignal) => Promise<void>;
  /**
   * 送信を呼ぶのと同じ同期の処理の中（onSend）で、送る直前の確認と同じ確かめを最後に通す。外れていれば例外を投げ、送らない。
   * 送る直前の確認の後、送信を呼ぶまでのすき間に起きた本人の変化・画面の保護で送らないため
   */
  commitSend?: (key: AbortSignal) => void;
  /** 送る処理が失敗した（送らずに止めたものを含む）。その確定の控えだけを外し、人数の取得を通常に戻す */
  onSendFailed?: (key: AbortSignal) => void;
};

export function ChannelArchiveDialog(props: DialogProps) {
  // 対象のチャンネルが替わったら作り直す。前の版・理由・待機・再認証・遅い結果を引き継がない
  return <ArchiveDialogBody key={props.channelId} {...props} />;
}

function ArchiveDialogBody({
  channelId,
  channelName,
  version: openedVersion,
  onClose,
  onArchived,
  onForbidden,
  abortSignal,
  meta,
  composers,
  subscribeComposers,
  onRetryComposers,
  onConfirmStart,
  beforeSend,
  commitSend,
  onSendFailed,
}: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reauth = useRef<AbortController | null>(null);
  // 送る版は開いた時点のもの（背景の再取得で進んだ版で送らない）
  const [version] = useState(openedVersion);
  const archive = useArchiveChannel(channelId, onArchived, meta);
  const refetchDetail = useRefetchChannelDetail(channelId);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string>();
  const choice = useComposerChoice(composers, channelId, subscribeComposers);
  const title = `チャンネル「${channelName}」をアーカイブしますか`;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  // 画面が閉じたときは要求前の再認証だけを中止する。
  useEffect(() => () => reauth.current?.abort(), []);

  function confirm() {
    const parsed = archiveReasonSchema.safeParse(reason);
    if (!parsed.success) {
      setReasonError(
        `理由は${ARCHIVE_REASON_MAX_LENGTH}文字以内で入力してください`,
      );
      return;
    }
    setReasonError(undefined);
    const input =
      parsed.data == null ? { version } : { version, reason: parsed.data };
    const controller = linkAbort(abortSignal);
    // 押す直前に受信済みの再入力があれば、始めずに止めた案内を出す。前の確定の失敗も、選び直した後に残さない
    if (!choice.begin(controller)) {
      archive.reset();
      return;
    }
    reauth.current = controller;
    onConfirmStart?.(controller.signal);
    // 送る直前の確認・最後の確かめでの失敗（実際の送信の失敗ではない）。人数の取得での拒否は、取得の側が各画面の確かめへ渡している
    const check = { failed: false };
    archive.mutate(
      {
        ...input,
        reauthSignal: controller.signal,
        ...(beforeSend === undefined
          ? {}
          : {
              beforeSend: async (signal: AbortSignal) => {
                try {
                  await beforeSend(signal);
                } catch (error) {
                  check.failed = true;
                  throw error;
                }
              },
            }),
        onSend: () => {
          // 再認証の後、送る直前にも、再入力で失効した確定でないかを確かめる
          if (!choice.isLive(controller))
            throw new Error(
              "書き込みが再開されたため、アーカイブを送りませんでした",
            );
          // 送信を呼ぶのと同じ同期の処理の中で、送る直前の確認と同じ確かめを通す（この後は待たずに送信を呼ぶ）
          try {
            commitSend?.(controller.signal);
          } catch (error) {
            check.failed = true;
            throw error;
          }
          choice.sent(controller);
        },
      },
      {
        onError: (error) => {
          // 送り直しはしない。人数の取得を通常に戻し、選び直せるようにする
          onSendFailed?.(controller.signal);
          // 書き込みの再開で止めた確定の失敗は、止めた案内で知らせる。選び直した後にも失敗の文として残さない
          // （onError の中の reset は、画面へ通知する前に結果を待機中へ戻す。onSettled はこの後も呼ばれる）
          if (!choice.isLive(controller)) {
            archive.reset();
            return;
          }
          if (check.failed || !isApiError(error)) return;
          if (isConflictError(error)) void refetchDetail();
          else if (error.code === "FORBIDDEN" || error.status === 404)
            onForbidden?.();
        },
        onSettled: () => choice.sent(controller),
      },
    );
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!archive.isPending) onClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">{title}</h2>
      <p className="mb-4">
        アーカイブすると、通常の一覧から消え、誰も投稿できなくなります。これまで見られた人は引き続き読め、検索もできます。書きかけの文は送信はできませんが、コピーできるよう画面に残ります。メッセージは残り、復元できます。
      </p>
      {choice.connected && (
        <ComposerNotice choice={choice} onRetry={onRetryComposers} />
      )}
      <TextAreaField
        label="理由（任意）"
        hint={`残り${Math.max(0, ARCHIVE_REASON_MAX_LENGTH - reason.length)}文字。参加者への通知に表示されます`}
        error={reasonError}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {/* 止めた確定の失敗は onError で、押す前に止めたときの前の確定の失敗は confirm で消す。止めた案内と並んで出ることはない */}
      {archive.isError && (
        <Alert tone="error" role="alert">
          {describeManageError(archive.error)}
        </Alert>
      )}
      <div className="flex gap-2">
        <ChoiceButtons
          choice={choice}
          pending={archive.isPending}
          onConfirm={confirm}
        />
        <Button
          variant="secondary"
          disabled={archive.isPending}
          onClick={onClose}
        >
          キャンセル
        </Button>
      </div>
    </dialog>
  );
}

type ComposerChoice = ReturnType<typeof useComposerChoice>;

type Seen = {
  /** 一度でも取得状態を受け取った（以後は渡されなくなっても未接続に戻さない） */
  connected: boolean;
  /** これまでに知った最後の要求番号 */
  issued: number;
  /** 要求番号が最も新しい結果 */
  result: ComposerResult | undefined;
  /** 最後に人数の情報が欠けた（渡されない・ほかの対象）ときの要求番号。これ以下の要求の結果では0人と知らせない */
  gapAt: number;
};

const NOTHING_SEEN: Seen = {
  connected: false,
  issued: 0,
  result: undefined,
  gapAt: 0,
};

/** 人数の情報が欠けた（またはほかの対象の結果だった）時点を覚える。初めから未接続なら何もしない */
function markGap(
  seen: Seen,
  composers: ArchiveComposerCount | undefined,
): Seen {
  if (composers === undefined && !seen.connected) return seen;
  if (seen.connected && seen.gapAt === seen.issued) return seen;
  return { ...seen, connected: true, gapAt: seen.issued };
}

/** 受け取った取得状態のうち、要求番号が新しい結果だけを取り込む。古い要求の遅着・同じ番号の2回目は捨てる */
function absorb(
  seen: Seen,
  composers: ArchiveComposerCount | undefined,
  channelId: string,
): Seen {
  // 情報の欠落・ほかのチャンネルの結果（対象の切り替え）は取り込まず、欠落の時点を覚える
  if (composers?.channelId !== channelId) return markGap(seen, composers);
  const own = composers;
  const incoming = own.status === "loading" ? undefined : own;
  const result =
    incoming !== undefined &&
    (seen.result === undefined || incoming.seq > seen.result.seq)
      ? incoming
      : seen.result;
  const issued = Math.max(seen.issued, own.issuedSeq, result?.seq ?? 0);
  if (seen.connected && result === seen.result && issued === seen.issued)
    return seen;
  return { ...seen, connected: true, issued, result };
}

/**
 * 最新の要求の正常な0人か。より新しい要求の発行済み・取得中では直前の0人を使わない。
 * 情報が欠けた後は、欠落の後に発行した要求の結果だけを使う（欠落前の要求の遅着・再受信では戻さない）
 */
function isLatestZero(latest: Seen) {
  const { result } = latest;
  return (
    result?.status === "success" &&
    result.count === 0 &&
    result.seq === latest.issued &&
    result.seq > latest.gapAt
  );
}

/** いま渡されている取得状態で、同じチャンネルの要求が走っているか（取得中、または結果より新しい要求の発行済み） */
function isFetchingNow(
  composers: ArchiveComposerCount | undefined,
  channelId: string,
) {
  if (composers?.channelId !== channelId) return false;
  return composers.status === "loading" || composers.issuedSeq > composers.seq;
}

/** 届いた結果が、同じチャンネルの正常な1人以上か */
function isOwnComposing(
  received: ArchiveComposerCount | undefined,
  channelId: string,
): received is Extract<ArchiveComposerCount, { status: "success" }> {
  return (
    received?.channelId === channelId &&
    received.status === "success" &&
    received.count > 0
  );
}

/**
 * 0人で押した確定のあと、今回届いた結果が、その0人より新しい要求の正常な1人以上か。受信と描画の両方がこれで決める。
 * 比べるのは押した0人の要求番号だけで、表示用に残した結果や最後に見た結果とは比べない。番号が逆順に届いても
 * （0人より新しい1人が、さらに新しい失敗や0人の後に届いても）判定は変わらない
 */
function inputResumed(
  received: ArchiveComposerCount | undefined,
  channelId: string,
  zeroSeq: number,
) {
  return isOwnComposing(received, channelId) && received.seq > zeroSeq;
}

/** 0人の表示で「アーカイブ」として押し、まだ送っていない確定。seq は画面に出ていた0人の結果の要求番号 */
type ZeroConfirm = { seq: number; controller: AbortController };

/**
 * 持っている未送信の確定なら失効させる（失効の集合に入れ、送る前の再認証を中止し、参照から外す）。
 * もう持っていない（送り始めた・既に止めた）確定には何もしない。受信・描画のどちらから何度呼んでも結果は同じ
 */
function expireHeld(
  held: RefObject<ZeroConfirm | undefined>,
  voided: RefObject<WeakSet<AbortController>>,
  controller: AbortController,
) {
  if (held.current?.controller !== controller) return false;
  held.current = undefined;
  voided.current.add(controller);
  controller.abort();
  return true;
}

/**
 * 人数の取得状態から、確定できるか・0人になったと知らせるかを決める。
 * 取得中・失敗を0人として扱わない。「待つ」の後に発行した要求のうち、最新の要求の正常な0人だけを「0人になった」とする。
 */
function useComposerChoice(
  composers: ArchiveComposerCount | undefined,
  channelId: string,
  subscribeComposers: ArchiveComposerSubscribe | undefined,
) {
  const [seen, setSeen] = useState(() =>
    absorb(NOTHING_SEEN, composers, channelId),
  );
  const latest = absorb(seen, composers, channelId);
  if (latest !== seen) setSeen(latest);
  // 「待つ」を押した時点で最後に発行されていた要求番号。これ以下の要求の結果では知らせない
  const [waitAfter, setWaitAfter] = useState<number>();
  // 未送信の確定の正。受信の処理・送る直前・描画の確定の時点から同期に読む（描画の途中では読まず、書かない）
  const held = useRef<ZeroConfirm | undefined>(undefined);
  // 描画の途中の検知に使う写し。送り始めの更新より先に描画されて古いことがあるため、確定の時点で held と照らす
  const [zeroConfirm, setZeroConfirm] = useState<ZeroConfirm>();
  // 再入力で止めた確定。止めるのは送る前の再認証だけ。案内は選び直すまで出す
  const [stopped, setStopped] = useState<AbortController>();
  const voided = useRef(new WeakSet<AbortController>());
  // 購読で受けた正常な1人以上のうち、最も新しい要求番号（描画の前に押された確定を止めるため）
  const resumedSeq = useRef(0);
  // 購読で知った最大の発行番号（取得中を含む）。描画の前に「待つ」を押しても、待つより前に出した要求で知らせないため
  const subscribedIssued = useRef(0);
  // 部品は対象のチャンネルごとに作り直すため、受け手が比べる対象は変わらない
  const target = useRef(channelId);
  const { result } = latest;
  const zero = result?.status === "success" && result.count === 0;
  const waiting = waitAfter !== undefined;
  const becameZero =
    waitAfter !== undefined &&
    isLatestZero(latest) &&
    result !== undefined &&
    result.seq > waitAfter;
  const canConfirm = !latest.connected || becameZero || (!waiting && zero);
  // 描画の途中の検知（購読を渡さない呼び出し元のため）。表示用に残した結果ではなく、今回届いた composers で決める。
  // 失効と中止は確定の時点で held を確かめて行う
  if (
    zeroConfirm !== undefined &&
    inputResumed(composers, channelId, zeroConfirm.seq)
  ) {
    setZeroConfirm(undefined);
    setWaitAfter(undefined);
    setStopped(zeroConfirm.controller);
  }
  useLayoutEffect(() => {
    if (stopped === undefined || voided.current.has(stopped)) return;
    // 描画が古い写しで検知しても、送り始めた確定（もう held にない）は止めず、止めた案内も出さない
    if (!expireHeld(held, voided, stopped)) setStopped(undefined);
  }, [stopped]);
  // 受信した時点で、描画を待たずに同期に失効させる。表示の更新は後でよい
  useEffect(() => {
    if (subscribeComposers === undefined) return;
    return subscribeComposers((received) => {
      if (received.channelId !== target.current) return;
      subscribedIssued.current = Math.max(
        subscribedIssued.current,
        received.issuedSeq,
      );
      if (!isOwnComposing(received, target.current)) return;
      resumedSeq.current = Math.max(resumedSeq.current, received.seq);
      const confirm = held.current;
      if (
        confirm === undefined ||
        !inputResumed(received, target.current, confirm.seq)
      )
        return;
      expireHeld(held, voided, confirm.controller);
      setZeroConfirm(undefined);
      setWaitAfter(undefined);
      setStopped(confirm.controller);
    });
  }, [subscribeComposers]);

  return {
    connected: latest.connected,
    result,
    // いま渡されている取得状態で、要求が走っている（やり直し・次の取得の最中）。累計の発行番号では決めない
    // （反映しなかった・取り消した要求の後に、押せないまま残さない。レビュー2回目の重大2）
    refreshing: isFetchingNow(composers, channelId),
    waiting,
    becameZero,
    stopped: stopped !== undefined,
    canConfirm,
    wait: () => {
      setStopped(undefined);
      setWaitAfter(Math.max(latest.issued, subscribedIssued.current));
    },
    /**
     * 確定を始める。人数の取得につながっていて、0人の表示で「アーカイブ」として押した確定は、送る前に入力が戻ったら止める。
     * 押す直前に受信済みで、まだ描画していない1人以上があれば、始めずに止めて false を返す
     */
    begin: (controller: AbortController) => {
      setStopped(undefined);
      // つながっているときに canConfirm が真なのは0人の表示（「アーカイブ」）だけ。次の人数を取得中でも、出ていた0人の番号で守る
      const confirm =
        latest.connected && canConfirm && result !== undefined
          ? { seq: result.seq, controller }
          : undefined;
      held.current = confirm;
      setZeroConfirm(confirm);
      if (confirm === undefined || resumedSeq.current <= confirm.seq)
        return true;
      expireHeld(held, voided, controller);
      setZeroConfirm(undefined);
      setWaitAfter(undefined);
      setStopped(controller);
      return false;
    },
    /** 再入力で失効していない確定か（送る直前に確かめる） */
    isLive: (controller: AbortController) => !voided.current.has(controller),
    /** 送り始めた（または終わった）確定は、もう止めない */
    sent: (controller: AbortController) => {
      if (held.current?.controller === controller) held.current = undefined;
      setZeroConfirm((current) =>
        current?.controller === controller ? undefined : current,
      );
    },
  };
}

function ChoiceButtons({
  choice,
  pending,
  onConfirm,
}: {
  choice: ComposerChoice;
  pending: boolean;
  onConfirm: () => void;
}) {
  // 操作ごとに key を分け、押している途中で人数が変わっても、同じボタン要素を別の操作に使い回さない
  // （「待つ」を押して離す前に0人が届いても、離した操作が「アーカイブ」にならない）。替わった後のボタンへはフォーカスを移さない
  if (choice.canConfirm)
    return (
      <Button
        key="confirm"
        variant="danger"
        disabled={pending}
        onClick={onConfirm}
      >
        アーカイブ
      </Button>
    );
  return (
    <>
      {!choice.waiting && (
        <Button
          key="wait"
          variant="secondary"
          disabled={pending}
          onClick={choice.wait}
        >
          待つ
        </Button>
      )}
      <Button
        key="proceed"
        variant="danger"
        disabled={pending}
        onClick={onConfirm}
      >
        そのまま進む
      </Button>
    </>
  );
}

/** 書き込み中の人数の案内。人数だけを出し、取得中・失敗は0人と言わない */
type RetryProp = { onRetry: (() => void) | undefined };

function ComposerNotice({
  choice,
  onRetry,
}: { choice: ComposerChoice } & RetryProp) {
  if (choice.becameZero)
    return (
      <Alert tone="info" role="status">
        書き込み中の人が0人になりました。確定するときは「アーカイブ」を押してください
      </Alert>
    );
  // 止めた案内は、選び直すまで出し続ける（その後に0人へ戻っても、黙って通常の確定に戻さない）
  return (
    <>
      {choice.stopped && (
        <Alert tone="warning" role="alert">
          書き込みを始めた人がいるため、アーカイブを止めました。もう一度選んでください
        </Alert>
      )}
      <CountNotice choice={choice} onRetry={onRetry} />
    </>
  );
}

function CountNotice({
  choice,
  onRetry,
}: { choice: ComposerChoice } & RetryProp) {
  const { result, waiting } = choice;
  const waitingLine = waiting && (
    <p className="mb-4">書き終わるのを待っています</p>
  );
  if (result?.status === "error")
    return (
      <>
        <Alert tone="error" role="alert">
          書き込み中の人数を確認できませんでした
        </Alert>
        {/* やり直しの取得中は押せない。押しても理由・待機の境界・止めた案内は消さない */}
        {onRetry !== undefined && (
          <Button
            variant="secondary"
            disabled={choice.refreshing}
            onClick={onRetry}
          >
            もう一度読み込む
          </Button>
        )}
        {waitingLine}
      </>
    );
  if (result?.status === "success" && result.count > 0)
    return (
      <>
        <p className="mb-4">
          書き込み中の人が{result.count}人います。
          {!waiting && "「待つ」か「そのまま進む」を選んでください"}
        </p>
        {waitingLine}
      </>
    );
  if (result?.status === "success" && !waiting) return null;
  return (
    <>
      <p className="mb-4">書き込み中の人数を確認しています</p>
      {waitingLine}
    </>
  );
}
