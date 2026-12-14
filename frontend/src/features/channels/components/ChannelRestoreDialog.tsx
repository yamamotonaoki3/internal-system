// アーカイブしたチャンネルの復元の確認（#143。EP-2-38）。S-39・S-38（#143-b）が使う共通の部品。
// 「復元」→ 再認証（S-26）→ 送る。409（ほかの操作が先に確定した）は文を出す。
// S-38 は、行の資格（eligible）が消えたら送る前に閉じる（C-240）。閉じると再認証も中止する。
// 送った後は、資格を確かめられない間は名前を消し、後で行が戻っても名前は出さない。
// 受け付けの前に資格を失ったかは、完了の文にも使う（受け付けの後に行が消えるのは、この復元でも起こる）。
import type { MutationMeta } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { useSession } from "../../auth";
import { linkAbort } from "../../management-access";
import { describeManageError, isApiError } from "../describe-error";
import { hasLost, type LossWatch } from "../hooks/loss-watch";
import { useRestoreChannel } from "../hooks/useManageChannel";

export function ChannelRestoreDialog({
  channelId,
  channelName,
  version: openedVersion,
  eligible = true,
  listFailed = false,
  onClose,
  onIneligible,
  onForbidden,
  onFailed,
  onRestored,
  watchLoss,
  abortSignal,
  meta,
}: {
  channelId: string;
  channelName: string;
  version: number;
  /** 最新の一覧で復元できる対象か */
  eligible?: boolean;
  /** 一覧の取得に失敗している（資格を確かめられない） */
  listFailed?: boolean;
  onClose: () => void;
  onIneligible?: () => void;
  /** サーバーが資格を理由に拒否した（対象の名前を含む文は出さない） */
  onForbidden?: () => void;
  /** 名前を消した後で、復元が失敗した */
  onFailed?: () => void;
  /** lost が true なら、資格を失ったことがある。結果の文に対象の名前を出さない */
  onRestored?: (lost: boolean) => void;
  /** 送る時点から、一覧の失敗と対象の消失を見張る */
  watchLoss?: () => LossWatch;
  /** 画面の資格を失ったら、送る前の再認証を中止する */
  abortSignal?: AbortSignal;
  meta?: MutationMeta;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  // 送る版は開いた時点のもの（背景の再取得で進んだ版で送らない）
  const [version] = useState(openedVersion);
  const request = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<"confirm" | "sent" | "accepted">(
    "confirm",
  );
  const [nameHidden, setNameHidden] = useState(false);
  // 成功・失敗の処理は送る前の描画で作られるため、今の値は ref から読む
  const nameHiddenNow = useRef(false);
  const lost = useRef(false);
  const watch = useRef<LossWatch>(undefined);
  // 実際に送った後だけ、失敗の扱いを見張りの結果で変える
  const posted = useRef(false);
  const restore = useRestoreChannel(
    channelId,
    {
      reauthSignal: () => request.current?.signal,
      onSend: () => {
        posted.current = true;
        setPhase("sent");
      },
      onAccepted: () => {
        if (hasLost(watch.current)) lost.current = true;
        setPhase("accepted");
      },
    },
    meta,
  );
  if (!nameHidden && (listFailed || !eligible)) setNameHidden(true);
  // 再認証は読み込んだセッションの再認証の時刻を更新するため、単独で開かれた場合もセッションを読み込んでおく
  useSession();
  const title = nameHidden
    ? "チャンネルの復元"
    : `チャンネル「${channelName}」を復元しますか`;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      request.current?.abort();
      dialog?.close();
    };
  }, []);

  useEffect(() => {
    nameHiddenNow.current = nameHidden;
  }, [nameHidden]);

  useEffect(() => {
    if (phase !== "accepted" && (listFailed || !eligible)) lost.current = true;
  }, [phase, listFailed, eligible]);

  // 送った後は、応答が出るまで閉じない（結果を知らせる）
  useEffect(() => {
    if (eligible || phase !== "confirm") return;
    onIneligible?.();
  }, [eligible, phase, onIneligible]);

  function submit() {
    request.current = linkAbort(abortSignal);
    watch.current = watchLoss?.();
    posted.current = false;
    restore.mutate(version, {
      onSuccess: () =>
        onRestored?.(lost.current || (watch.current?.failed() ?? false)),
      onError: (error) => {
        if (
          isApiError(error) &&
          (error.code === "FORBIDDEN" || error.status === 404)
        )
          onForbidden?.();
        // 資格を失っているのに確認へ失敗の文を出すと、直後に確認が閉じて失敗が伝わらない
        else if (
          nameHiddenNow.current ||
          (posted.current && hasLost(watch.current))
        )
          onFailed?.();
        // 名前を出したままの失敗は確認の中に出し、送る前と同じ扱いに戻す
        else setPhase("confirm");
      },
    });
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!restore.isPending) onClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">{title}</h2>
      {nameHidden ? (
        <p role="status">復元の結果を確かめています</p>
      ) : (
        <>
          <p className="mb-4">
            復元すると、元の参加者・メッセージのまま、また使えるようになります。参加者に通知します。
          </p>
          {restore.isError && (
            <Alert tone="error" role="alert">
              {describeManageError(restore.error)}
            </Alert>
          )}
          <div className="flex gap-2">
            <Button disabled={restore.isPending} onClick={submit}>
              復元
            </Button>
            <Button
              variant="secondary"
              disabled={restore.isPending}
              onClick={onClose}
            >
              キャンセル
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
}
