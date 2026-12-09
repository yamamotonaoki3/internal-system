import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import {
  ANNOUNCEMENT_REASON_MAX,
  changeRequestReasonSchema,
  type ChangeRequestKind,
} from "../../../../../shared/announcement-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { useGuardedClose } from "../../leave-guard";
import { requestKindText } from "../hooks/announcement-notice-text";
import type { AnnouncementOutcome } from "../hooks/announcement-outcome";
import type { AnnouncementActionTarget } from "../hooks/useAnnouncementModeration";
import { useCreateChangeRequest } from "../hooks/useCreateChangeRequest";
import { useRoomChangeRequestContext } from "../hooks/useRoomChangeRequests";

const formSchema = z.object({ reason: changeRequestReasonSchema });

export function ChangeRequestDialog({
  target,
  kind,
  onClose,
  onOutcome,
}: {
  target: AnnouncementActionTarget;
  kind: ChangeRequestKind;
  onClose: () => void;
  onOutcome: (result: AnnouncementOutcome) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const room = useRoomChangeRequestContext();
  const duplicate = room?.kindsOf(target.messageId).includes(kind) ?? false;
  const send = useCreateChangeRequest();
  const label = requestKindText[kind];
  const title = `お知らせの投稿の${label}の依頼`;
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
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const submit = handleSubmit(async ({ reason }) => {
    if (duplicate) return;
    const result = await send(target, kind, reason);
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
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        void requestClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <form onSubmit={(event) => void submit(event)} noValidate>
        <h2 className="mb-4 text-xl font-bold">{title}</h2>
        <p className="mb-4">
          {target.authorName}さんに投稿の{label}を依頼します。
        </p>
        {errors.root?.server?.message && (
          <Alert tone="error" role="alert">
            {errors.root.server.message}
          </Alert>
        )}
        {duplicate && (
          <Alert tone="info" role="status">
            すでに{label}が依頼されています
          </Alert>
        )}
        {(!duplicate || reason !== "") && (
          <TextAreaField
            {...register("reason")}
            label="理由"
            readOnly={isSubmitting || duplicate}
            hint={`任意・${ANNOUNCEMENT_REASON_MAX}文字まで。`}
            error={errors.reason?.message}
          />
        )}
        <div className="mt-2 flex gap-2">
          {!duplicate && (
            <Button type="submit" disabled={isSubmitting}>
              依頼する
            </Button>
          )}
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
