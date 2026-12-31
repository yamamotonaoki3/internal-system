// 案件のアーカイブの確認（S-17。EP-5-21。#151）。理由は任意で、前後の空白を除いて 1〜500 文字（規則は shared/case-rules.ts の caseArchiveBodySchema。サーバーと同じ）。
// 空・空白だけなら理由を送らない。画面が外れたら、再認証の待ちを中止する（送った後の応答には触れない）。「アーカイブ」→ 再認証（S-26）→ 送る。
// 送信中は二重に送らせない。422 は fields の項目（理由）の欄に出す。成功したら onArchived（画面が一覧へ移る）。
// 説明と案内（本人の決定 2026-12-28：入力中の参加者の書きかけが消えること、見る・元に戻す機能がまだ無いこと）は、理由の欄・ボタンより前に置き、
// ダイアログの説明（aria-describedby）にして、開いたときに読み上げで届くようにする。
import { useEffect, useId, useRef, useState } from "react";
import { caseArchiveBodySchema } from "../../../../../shared/case-rules";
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
  const descriptionId = useId();
  const noticeId = useId();
  const archive = useArchiveCase(userId, caseId, roomId, onArchived);
  const [reason, setReason] = useState("");
  const dialogTitle = `案件「${caseTitle}」をアーカイブしますか`;
  const trimmed = reason.trim();
  // 送る本文は、サーバーと同じ規則で確かめる（空・空白だけは理由なし）
  const parsed = caseArchiveBodySchema.safeParse(
    trimmed === "" ? {} : { reason: trimmed },
  );
  const tooLong = !parsed.success;
  const reauthWait = useRef<AbortController | null>(null);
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
  // 画面・資格がなくなって外れたら、再認証の待ちを中止する（送る前の待ちだけ。送った後は止めない）
  useEffect(() => () => reauthWait.current?.abort(), []);

  function confirm() {
    if (!parsed.success || archive.isPending) return;
    const waiting = new AbortController();
    reauthWait.current = waiting;
    const { reason: checked } = parsed.data;
    archive.submit(
      checked === undefined || checked === null ? {} : { reason: checked },
      waiting.signal,
    );
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={dialogTitle}
      aria-describedby={`${descriptionId} ${noticeId}`}
      onCancel={(event) => {
        event.preventDefault();
        if (!archive.isPending) onClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">{dialogTitle}</h2>
      <p id={descriptionId} className="mb-4">
        アーカイブすると、案件は一覧・検索から消え、参加者にも見えなくなります。メッセージ・TODO・添付は削除されません。
      </p>
      <div id={noticeId}>
        <Alert tone="warning" as="p">
          入力中の参加者の書きかけは消えます。アーカイブした案件を見たり元に戻したりする機能は、まだありません。
        </Alert>
      </div>
      <TextAreaField
        label="理由（任意）"
        hint={`残り${Math.max(0, ARCHIVE_REASON_MAX_LENGTH - trimmed.length)}文字。参加者への通知に表示されます`}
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
