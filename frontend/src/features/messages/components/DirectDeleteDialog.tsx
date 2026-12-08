import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import {
  ANNOUNCEMENT_DELETE_REASON_MAX,
  announcementDeleteReasonSchema,
} from "../../../../../shared/announcement-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { useGuardedClose } from "../../leave-guard";
import type { AnnouncementActionTarget } from "../hooks/useAnnouncementModeration";
import {
  useDirectDeleteMessage,
  type AnnouncementDeleteOutcome,
} from "../hooks/useDirectDeleteMessage";

const formSchema = z.object({ reason: announcementDeleteReasonSchema });
const title = "お知らせの投稿の削除";

export function DirectDeleteDialog({
  target,
  onClose,
  onOutcome,
}: {
  target: AnnouncementActionTarget;
  onClose: () => void;
  onOutcome: (result: AnnouncementDeleteOutcome) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const send = useDirectDeleteMessage();
  const {
    control,
    register,
    handleSubmit,
    setFocus,
    setError,
    formState: { errors, isSubmitting },
  } = useForm({
    defaultValues: { reason: "" },
    resolver: zodResolver(formSchema),
  });
  const reason = useWatch({ control, name: "reason" });
  const { requestClose, release } = useGuardedClose({
    isDirty: reason !== "",
    onDiscard: onClose,
    onClose,
    focus: () => setFocus("reason"),
    busy: isSubmitting,
  });
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const submit = handleSubmit(async ({ reason: value }) => {
    const result = await send(target, value);
    switch (result.kind) {
      case "notSent":
        return;
      case "field":
        setError("reason", { message: result.message }, { shouldFocus: true });
        return;
      case "error":
        setError("root.server", { message: result.message });
        return;
      default:
        release();
        onOutcome(result);
    }
  });

  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        void requestClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
        noValidate
      >
        <h2 className="mb-4 text-xl font-bold">{title}</h2>
        <p className="mb-4">{target.authorName}さんの投稿を削除します。</p>
        {errors.root?.server?.message && (
          <Alert tone="error" role="alert">
            {errors.root.server.message}
          </Alert>
        )}
        <TextAreaField
          {...register("reason")}
          label="理由"
          required
          readOnly={isSubmitting}
          hint={`必須・${ANNOUNCEMENT_DELETE_REASON_MAX}文字まで。個人名や機密は書かないでください。`}
          error={errors.reason?.message}
        />
        <div className="flex gap-2">
          <Button type="submit" variant="danger" disabled={isSubmitting}>
            削除する
          </Button>
          <Button
            variant="secondary"
            disabled={isSubmitting}
            onClick={() => void requestClose()}
          >
            キャンセル
          </Button>
        </div>
      </form>
    </dialog>
  );
}
