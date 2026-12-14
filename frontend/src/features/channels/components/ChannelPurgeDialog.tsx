import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import {
  ARCHIVE_REASON_MAX_LENGTH,
  purgeReasonSchema,
} from "../../../../../shared/channel-name-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { describeManageError, isApiError } from "../describe-error";
import { usePurgeChannel } from "../hooks/useManageChannel";

const formSchema = z.object({ reason: purgeReasonSchema });

type LossWatch = { failed: () => boolean; rowLost: () => boolean };

/** 送った後に一覧が失敗したか、対象が消えたか（画面に届く前でもキャッシュから分かる） */
function hasLost(watch: LossWatch | undefined) {
  return watch !== undefined && (watch.failed() || watch.rowLost());
}

export function ChannelPurgeDialog({
  channelId,
  channelName,
  version,
  opener,
  focusFallback,
  eligible = true,
  listFailed = false,
  onClose,
  onIneligible,
  onForbidden,
  onFailed,
  onPurged,
  watchLoss,
}: {
  channelId: string;
  channelName: string;
  version: number;
  opener: HTMLButtonElement;
  focusFallback: React.RefObject<HTMLHeadingElement | null>;
  /** 最新の一覧で削除できる対象か */
  eligible?: boolean;
  /** 一覧の取得に失敗している（資格を確かめられない） */
  listFailed?: boolean;
  onClose: () => void;
  /** 送る前に資格を確かめられなくなった */
  onIneligible?: () => void;
  onForbidden: () => void;
  /** 名前を消した後で、削除が失敗した */
  onFailed?: () => void;
  /** lost が true なら、資格を失ったことがある。結果の文に対象の名前を出さない */
  onPurged: (lost: boolean) => void;
  /** 送る時点から、一覧の失敗と対象の消失を見張る */
  watchLoss?: () => LossWatch;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"confirm" | "sent" | "accepted">(
    "confirm",
  );
  const [nameHidden, setNameHidden] = useState(false);
  // 成功・失敗の処理は送る前の描画で作られるため、今の値は ref から読む
  const nameHiddenNow = useRef(false);
  const lost = useRef(false);
  const purge = usePurgeChannel(channelId);
  const {
    register,
    handleSubmit,
    control,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(formSchema),
    defaultValues: { reason: "" },
  });
  const reason = useWatch({ control, name: "reason" }).trim();
  if (!nameHidden && (listFailed || !eligible)) setNameHidden(true);
  const title = nameHidden
    ? "チャンネルの削除"
    : `チャンネル「${channelName}」を削除しますか`;

  useEffect(() => {
    nameHiddenNow.current = nameHidden;
  }, [nameHidden]);

  useEffect(() => {
    if (phase !== "accepted" && (listFailed || !eligible)) lost.current = true;
  }, [phase, listFailed, eligible]);

  // 送った後は閉じない（閉じると POST を中断し、結果を知らせられず、二重に送れる）
  useEffect(() => {
    if (phase === "confirm" && (listFailed || !eligible)) onIneligible?.();
  }, [phase, listFailed, eligible, onIneligible]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const heading = focusFallback.current;
    dialog?.showModal();
    return () => {
      request.current?.abort();
      dialog?.close();
      if (opener.isConnected) opener.focus();
      else heading?.focus();
    };
  }, [opener, focusFallback]);

  async function submit(input: z.infer<typeof formSchema>) {
    const controller = new AbortController();
    request.current = controller;
    setServerError(null);
    const watch = watchLoss?.();
    let sentWatch: LossWatch | undefined;
    try {
      await purge({ ...input, version }, controller.signal, {
        onSend: () => {
          sentWatch = watch;
          setPhase("sent");
        },
        onAccepted: () => {
          if (hasLost(watch)) lost.current = true;
          setPhase("accepted");
        },
      });
      if (!controller.signal.aborted)
        onPurged(lost.current || (watch?.failed() ?? false));
    } catch (error) {
      if (controller.signal.aborted) return;
      // 資格を失っているのに確認へ失敗の文を出すと、直後に確認が閉じて失敗が伝わらない
      if (isApiError(error) && error.code === "FORBIDDEN") onForbidden();
      else if (nameHiddenNow.current || hasLost(sentWatch)) onFailed?.();
      else {
        setServerError(describeManageError(error));
        setPhase("confirm");
      }
    }
  }

  const reasonError =
    reason.length === 0
      ? "削除の理由を入力してください"
      : `理由は${ARCHIVE_REASON_MAX_LENGTH}文字以内で入力してください`;
  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
      onCancel={(event) => {
        event.preventDefault();
        if (!isSubmitting) onClose();
      }}
    >
      <h2 className="mb-4 text-xl font-bold">{title}</h2>
      {nameHidden ? (
        <p role="status">削除の結果を確かめています</p>
      ) : (
        <>
          <p className="mb-4">
            メッセージ・返信・リアクション・添付・未読をすべて消します。元に戻せません。
          </p>
          <form
            noValidate
            onSubmit={(event) => void handleSubmit(submit)(event)}
          >
            <TextAreaField
              label="理由"
              required
              readOnly={isSubmitting}
              hint={`残り${Math.max(0, ARCHIVE_REASON_MAX_LENGTH - reason.length)}文字。個人名や機密は書かないでください。`}
              error={errors.reason === undefined ? undefined : reasonError}
              {...register("reason")}
            />
            {serverError !== null && (
              <Alert tone="error" role="alert">
                {serverError}
              </Alert>
            )}
            <div className="flex gap-2">
              <Button type="submit" variant="danger" disabled={isSubmitting}>
                削除
              </Button>
              <Button
                variant="secondary"
                disabled={isSubmitting}
                onClick={onClose}
              >
                キャンセル
              </Button>
            </div>
          </form>
        </>
      )}
    </dialog>
  );
}
