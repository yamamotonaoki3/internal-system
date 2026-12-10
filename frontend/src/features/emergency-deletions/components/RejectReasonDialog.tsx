import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ANNOUNCEMENT_REASON_MAX,
  changeRequestReasonSchema,
} from "../../../../../shared/announcement-rules";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { useGuardedClose } from "../../leave-guard";

export function RejectReasonDialog({
  pending,
  fieldError,
  notice,
  onChange,
  onSubmit,
  onClose,
}: {
  pending: boolean;
  fieldError: string | undefined;
  notice: string | undefined;
  onChange: () => void;
  onSubmit: (reason: string | null, origin: HTMLButtonElement | null) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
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
  useEffect(() => {
    if (notice !== undefined) submitRef.current?.focus();
  }, [notice]);
  useEffect(() => {
    if (fieldError !== undefined) reasonRef.current?.focus();
  }, [fieldError]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const result = changeRequestReasonSchema.safeParse(reason);
    if (!result.success) {
      setError(result.error.issues[0]?.message);
      reasonRef.current?.focus();
      return;
    }
    setError(undefined);
    onSubmit(result.data, submitRef.current);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="却下の理由"
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
      onCancel={(event) => {
        event.preventDefault();
        void requestClose();
      }}
    >
      <h2 className="mb-4 text-xl font-bold">却下の理由</h2>
      <form noValidate onSubmit={submit}>
        <p className="mb-2 text-sm">個人名や機密は書かないでください</p>
        <TextAreaField
          ref={reasonRef}
          label="理由"
          hint={`任意、${ANNOUNCEMENT_REASON_MAX}文字まで。申請した人に表示されます`}
          value={reason}
          readOnly={pending}
          error={error ?? fieldError}
          onChange={(event) => {
            setReason(event.target.value);
            setError(undefined);
            onChange();
          }}
        />
        {notice !== undefined && (
          <p role="alert" className="mb-2 text-danger">
            {notice}
          </p>
        )}
        <div className="flex gap-2">
          <Button
            ref={submitRef}
            variant="danger"
            type="submit"
            aria-disabled={pending}
          >
            却下する
          </Button>
          <Button
            variant="secondary"
            aria-disabled={pending}
            onClick={() => void requestClose()}
          >
            キャンセル
          </Button>
        </div>
      </form>
    </dialog>
  );
}
