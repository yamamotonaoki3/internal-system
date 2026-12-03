import { useState } from "react";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import type { PersonalFolder } from "../api/personal-space-api";
import { describeError } from "../describe-error";
import { PersonalSpaceDialog } from "./PersonalFolderNameDialog";

export function PersonalFolderDeleteDialog({
  folder,
  busy,
  onDelete,
  onClose,
}: {
  folder: PersonalFolder;
  busy: boolean;
  onDelete: () => Promise<void>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setError(null);
    try {
      await onDelete();
    } catch (failure) {
      setError(describeError(failure));
      return;
    }
    onClose();
  }
  return (
    <PersonalSpaceDialog
      title={`フォルダ「${folder.name}」を削除`}
      busy={busy}
      onClose={onClose}
    >
      <p className="mb-4">中の登録は残り、「フォルダなし」に移ります。</p>
      {error !== null && (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" disabled={busy} onClick={() => void remove()}>
          削除する
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          キャンセル
        </Button>
      </div>
    </PersonalSpaceDialog>
  );
}
