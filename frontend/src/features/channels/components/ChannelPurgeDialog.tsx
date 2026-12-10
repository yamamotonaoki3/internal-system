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

export function ChannelPurgeDialog({
  channelId,
  channelName,
  version,
  opener,
  focusFallback,
  onClose,
  onForbidden,
  onPurged,
}: {
  channelId: string;
  channelName: string;
  version: number;
  opener: HTMLButtonElement;
  focusFallback: React.RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
  onForbidden: () => void;
  onPurged: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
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
  const title = `チャンネル「${channelName}」を削除しますか`;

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
    try {
      await purge({ ...input, version }, controller.signal);
      if (!controller.signal.aborted) onPurged();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (isApiError(error) && error.code === "FORBIDDEN") onForbidden();
      else setServerError(describeManageError(error));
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
      <p className="mb-4">
        メッセージ・返信・リアクション・添付・未読をすべて消します。元に戻せません。
      </p>
      <form noValidate onSubmit={(event) => void handleSubmit(submit)(event)}>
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
          <Button variant="secondary" disabled={isSubmitting} onClick={onClose}>
            キャンセル
          </Button>
        </div>
      </form>
    </dialog>
  );
}
