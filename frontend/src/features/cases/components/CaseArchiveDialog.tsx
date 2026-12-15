// 案件のアーカイブの確認（S-17。EP-5-21。#151）。理由は任意で 500 文字まで（規則は shared/channel-name-rules.ts）。「アーカイブ」→ 再認証（S-26）→ 送る。
// 送信中は二重に送らせない。422 は fields の項目（理由）の欄に出す。成功したら onArchived（画面が一覧へ移る）。
import { useEffect, useRef, useState } from "react";
import { ARCHIVE_REASON_MAX_LENGTH } from "../../../../../shared/channel-name-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextAreaField } from "../../../components/TextAreaField";
import { describeError, isApiError } from "../describe-error";
import { useArchiveCase } from "../hooks/useArchiveCase";

export function CaseArchiveDialog({
  userId,
  caseId,
  roomId,
  title: caseTitle,
  onClose,
  onArchived,
}: {
  userId: string;
  caseId: string;
  roomId: string | null;
  title: string;
  onClose: () => void;
  onArchived: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const archive = useArchiveCase(userId, caseId, roomId);
  const [reason, setReason] = useState("");
  const dialogTitle = `案件「${caseTitle}」をアーカイブしますか`;
  const trimmed = reason.trim();
  const tooLong = trimmed.length > ARCHIVE_REASON_MAX_LENGTH;
  // サーバーが理由の欄を指して拒否した（422 の fields）
  const reasonRejected =
    archive.isError &&
    isApiError(archive.error) &&
    archive.error.status === 422 &&
    archive.error.fields?.includes("reason") === true;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  function confirm() {
    if (tooLong || archive.isPending) return;
    archive.mutate(trimmed === "" ? {} : { reason: trimmed }, {
      onSuccess: onArchived,
    });
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={dialogTitle}
      onCancel={(event) => {
        event.preventDefault();
        if (!archive.isPending) onClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">{dialogTitle}</h2>
      <p className="mb-4">
        アーカイブすると、案件は一覧・検索から消え、参加者にも見えなくなります。メッセージ・TODO・添付は削除されません。
      </p>
      <TextAreaField
        label="理由（任意）"
        hint={`残り${Math.max(0, ARCHIVE_REASON_MAX_LENGTH - reason.length)}文字。参加者への通知に表示されます`}
        error={
          tooLong || reasonRejected
            ? `理由は${ARCHIVE_REASON_MAX_LENGTH}文字以内で入力してください`
            : undefined
        }
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {archive.isError && !reasonRejected && (
        <Alert tone="error" role="alert">
          {describeError(archive.error)}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button
          variant="danger"
          disabled={archive.isPending || tooLong}
          onClick={confirm}
        >
          アーカイブ
        </Button>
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
