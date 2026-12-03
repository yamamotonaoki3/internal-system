import { useId, useState, type FormEvent } from "react";
import { PERSONAL_UNFILED } from "../../../../../shared/personal-space-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { describeError } from "../describe-error";
import { usePersonalFolders } from "../hooks/usePersonalFolders";
import { PersonalSpaceDialog } from "./PersonalFolderNameDialog";

export function MoveItemDialog({
  userId,
  folderId,
  busy,
  onMove,
  onClose,
}: {
  userId: string;
  folderId: string | null;
  busy: boolean;
  onMove: (id: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const folders = usePersonalFolders(userId);
  const groupId = useId();
  const original = folderId ?? PERSONAL_UNFILED;
  const [selected, setSelected] = useState(original);
  const [error, setError] = useState<string | null>(null);

  async function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || selected === original || !folders.query.isSuccess) return;
    setError(null);
    try {
      await onMove(selected === PERSONAL_UNFILED ? null : selected);
    } catch (failure) {
      setError(describeError(failure));
      return;
    }
    onClose();
  }

  return (
    <PersonalSpaceDialog title="フォルダを変える" busy={busy} onClose={onClose}>
      <form onSubmit={(event) => void move(event)}>
        {folders.query.isError && (
          <>
            <Alert tone="error" role="alert">
              {describeError(folders.query.error)}
            </Alert>
            <Button
              variant="secondary"
              disabled={folders.query.isFetching}
              onClick={() => void folders.query.refetch()}
            >
              再試行
            </Button>
          </>
        )}
        {folders.query.isPending && (
          <p role="status">フォルダを読み込み中です</p>
        )}
        {folders.query.isSuccess && (
          <fieldset disabled={busy} className="mb-4 space-y-1">
            <legend className="font-bold">移動先</legend>
            {[
              { id: PERSONAL_UNFILED, name: "フォルダなし" },
              ...folders.items,
            ].map(({ id, name }) => (
              <label
                key={id}
                className="flex min-h-11 items-center gap-2 wrap-anywhere"
              >
                <input
                  name={groupId}
                  type="radio"
                  checked={selected === id}
                  onChange={() => setSelected(id)}
                />
                {name}
              </label>
            ))}
            {folders.hasMore && (
              <Button
                variant="secondary"
                disabled={folders.query.isFetching}
                onClick={() => void folders.showMore()}
              >
                さらに表示
              </Button>
            )}
          </fieldset>
        )}
        {error !== null && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={busy || selected === original || !folders.query.isSuccess}
          >
            移動する
          </Button>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            キャンセル
          </Button>
        </div>
      </form>
    </PersonalSpaceDialog>
  );
}
