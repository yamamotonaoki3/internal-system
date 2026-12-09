import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import {
  ANNOUNCEMENT_REASON_MAX,
  EMERGENCY_DELETION_MARK,
  emergencyDeletionBodySchema,
} from "../../../../../shared/announcement-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { useGuardedClose } from "../../leave-guard";
import type { AnnouncementOutcome } from "../hooks/announcement-outcome";
import type { AnnouncementActionTarget } from "../hooks/useAnnouncementModeration";
import { useCreateEmergencyDeletionRequest } from "../hooks/useCreateEmergencyDeletionRequest";
import { useRoomChangeRequestContext } from "../hooks/useRoomChangeRequests";

const title = "お知らせの投稿の緊急削除を申請";

export function EmergencyDeletionRequestDialog({
  target,
  onClose,
  onOutcome,
}: {
  target: AnnouncementActionTarget;
  onClose: () => void;
  onOutcome: (result: AnnouncementOutcome) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const room = useRoomChangeRequestContext();
  const duplicate =
    room?.kindsOf(target.messageId).includes(EMERGENCY_DELETION_MARK) ?? false;
  const send = useCreateEmergencyDeletionRequest();
  const {
    control,
    register,
    handleSubmit,
    setFocus,
    setError,
    formState: { errors, isSubmitting },
  } = useForm({
    defaultValues: { reason: "" },
    resolver: zodResolver(emergencyDeletionBodySchema),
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
    const result = await send(target, reason);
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
          承認されるまで投稿は消えません。承認するのは全体管理者です。
        </p>
        {errors.root?.server?.message && (
          <Alert tone="error" role="alert">
            {errors.root.server.message}
          </Alert>
        )}
        {duplicate && (
          <Alert tone="info" role="status">
            すでに申請中です
          </Alert>
        )}
        {(!duplicate || reason !== "") && (
          <TextAreaField
            {...register("reason")}
            label="理由"
            required
            readOnly={isSubmitting || duplicate}
            hint={`必須・${ANNOUNCEMENT_REASON_MAX}文字まで。個人名や機密は書かないでください`}
            error={errors.reason?.message}
          />
        )}
        <div className="mt-2 flex gap-2">
          {!duplicate && (
            <Button type="submit" disabled={isSubmitting}>
              申請する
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
