import { useState, type FormEvent } from "react";
import { PERSONAL_UNFILED } from "../../../../../shared/personal-space-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { RadioGroup } from "../../../components/RadioGroup";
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
          <>
            <RadioGroup
              label="移動先"
              options={[
                { value: PERSONAL_UNFILED, label: "フォルダなし" },
                ...folders.items.map(({ id, name }) => ({
                  value: id,
                  label: name,
                })),
              ]}
              value={selected}
              onChange={setSelected}
              disabled={busy}
            />
            {folders.hasMore && (
              <div className="mb-4">
                <Button
                  variant="secondary"
                  disabled={busy || folders.query.isFetching}
                  onClick={() => void folders.showMore()}
                >
                  さらに表示
                </Button>
              </div>
            )}
          </>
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
