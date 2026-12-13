// アーカイブしたチャンネルの復元の確認（#143。EP-2-38）。S-39・S-38（#143-b）が使う共通の部品。
// 「復元」→ 再認証（S-26）→ 送る。409（ほかの操作が先に確定した）は文を出す。
// S-38 は、行の資格（eligible）が消えたら送る前に閉じる（C-240）。閉じると再認証も中止する。
import { useEffect, useRef, useState } from "react";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { useSession } from "../../auth";
import { describeManageError, isApiError } from "../describe-error";
import { useRestoreChannel } from "../hooks/useManageChannel";

export function ChannelRestoreDialog({
  channelId,
  channelName,
  version: openedVersion,
  eligible = true,
  onClose,
  onIneligible,
  onForbidden,
  onRestored,
}: {
  channelId: string;
  channelName: string;
  version: number;
  /** 最新の一覧で復元できる対象か */
  eligible?: boolean;
  onClose: () => void;
  onIneligible?: () => void;
  /** サーバーが資格を理由に拒否した（対象の名前を含む文は出さない） */
  onForbidden?: () => void;
  onRestored?: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  // 送る版は開いた時点のもの（背景の再取得で進んだ版で送らない）
  const [version] = useState(openedVersion);
  const request = useRef<AbortController | null>(null);
  const sent = useRef(false);
  const restore = useRestoreChannel(channelId, {
    reauthSignal: () => request.current?.signal,
    onSend: () => {
      sent.current = true;
    },
  });
  // 再認証は読み込んだセッションの再認証の時刻を更新するため、単独で開かれた場合もセッションを読み込んでおく
  useSession();
  const title = `チャンネル「${channelName}」を復元しますか`;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      request.current?.abort();
      dialog?.close();
    };
  }, []);

  // 送った後に行が消えるのは、この復元の成功で起こりうる。応答が出るまでは閉じない。
  useEffect(() => {
    if (eligible || restore.isSuccess || (restore.isPending && sent.current))
      return;
    onIneligible?.();
  }, [eligible, restore.isPending, restore.isSuccess, onIneligible]);

  function submit() {
    request.current = new AbortController();
    sent.current = false;
    restore.mutate(version, {
      onSuccess: onRestored,
      onError: (error) => {
        if (
          isApiError(error) &&
          (error.code === "FORBIDDEN" || error.status === 404)
        )
          onForbidden?.();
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
    </dialog>
  );
}
