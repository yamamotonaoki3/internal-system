// 却下の理由の入力（S-29）。前後の空白を除いて 1〜200 文字でなければ確定できない（送らない）。規則はチャンネルの作成申請と同じ（C-91）。
import { useEffect, useRef, useState, type FormEvent } from "react";
import { rejectReasonSchema } from "../../../../../shared/channel-name-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { useGuardedClose } from "../../leave-guard";

type Props = {
  pending: boolean;
  /** サーバーが理由の欄の誤りとして返した文（422）。入力は残し、欄のエラーとして出す */
  serverError?: string;
  /** 権限が残る拒否の文。ダイアログと入力は残す（C-220） */
  deniedMessage?: string;
  onSubmit: (reason: string) => void;
  onClose: () => void;
};

export function RejectReasonDialog({
  pending,
  serverError,
  deniedMessage,
  onSubmit,
  onClose,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();

  const { requestClose } = useGuardedClose({
    isDirty: reason !== "",
    onDiscard: () => setReason(""),
    focus: () => reasonRef.current?.focus(),
    onClose,
    busy: pending,
  });

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const parsed = rejectReasonSchema.safeParse(reason);
    if (!parsed.success) {
      setError("理由を1〜200文字で入力してください");
      return;
    }
    setError(undefined);
    onSubmit(parsed.data);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="却下の理由"
      onCancel={(event) => {
        event.preventDefault();
        void requestClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <section>
        <h2 className="mb-4 text-xl font-bold">却下の理由</h2>
        {deniedMessage !== undefined && (
          <Alert tone="error" role="alert">
            {deniedMessage}
          </Alert>
        )}
        <form onSubmit={submit} noValidate>
          <TextAreaField
            ref={reasonRef}
            label="理由"
            hint="1〜200文字。申請した人に表示されます"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            error={error ?? serverError}
          />
          <div className="flex gap-2">
            <Button type="submit" variant="danger" disabled={pending}>
              却下する
            </Button>
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => void requestClose()}
            >
              キャンセル
            </Button>
          </div>
        </form>
      </section>
    </dialog>
  );
}
