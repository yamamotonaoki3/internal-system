import { useEffect, useRef, useState } from "react";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import type { ChannelFolder } from "../api/channel-folder-api";
import { describeError } from "../describe-error";

export function FolderDeleteDialog({
  folder,
  onDelete,
  onClose,
}: {
  folder: ChannelFolder;
  onDelete: () => Promise<void>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  async function remove(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
    } catch (failure) {
      setError(describeError(failure));
      setBusy(false);
      return;
    }
    onClose();
  }
  const title = `フォルダ「${folder.name}」を削除`;
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">{title}</h2>
      <p className="mb-4">
        フォルダを削除します。中のチャンネルは「フォルダなし」に移ります。
      </p>
      {error !== null && (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button variant="danger" disabled={busy} onClick={() => void remove()}>
          削除する
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          キャンセル
        </Button>
      </div>
    </dialog>
  );
}
