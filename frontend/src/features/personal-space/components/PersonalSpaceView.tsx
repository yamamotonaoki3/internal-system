import { useState } from "react";
import type { PersonalItem } from "../../../../../shared/personal-space-rules";
import { PERSONAL_UNFILED } from "../../../../../shared/personal-space-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import type {
  ManagementAction,
  PersonalFolder,
} from "../api/personal-space-api";
import { describeError } from "../describe-error";
import { useManagePersonalSpace } from "../hooks/useManagePersonalSpace";
import { usePersonalFolders } from "../hooks/usePersonalFolders";
import { MoveItemDialog } from "./MoveItemDialog";
import { PersonalFolderDeleteDialog } from "./PersonalFolderDeleteDialog";
import { PersonalFolderNameDialog } from "./PersonalFolderNameDialog";
import { PersonalFolderSection } from "./PersonalFolderSection";

type Dialog =
  | { type: "name"; folder: PersonalFolder | null }
  | { type: "delete"; folder: PersonalFolder }
  | { type: "move"; itemId: string; folderId: string | null };

const successMessage = {
  create: "保存しました",
  rename: "保存しました",
  deleteFolder: "削除しました",
  move: "移動しました",
  deleteItem: "登録を解除しました",
};

export function PersonalSpaceView({ userId }: { userId: string }) {
  const folders = usePersonalFolders(userId);
  const manage = useManagePersonalSpace();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = manage.isPending;
  const close = () => setDialog(null);
  const empty = folders.items.length === 0 && folders.unfiledItemCount === 0;

  async function change(action: ManagementAction) {
    setNotice(null);
    setError(null);
    await manage.mutateAsync(action);
    setNotice(successMessage[action.type]);
  }

  async function removeItem(id: string) {
    try {
      await change({ type: "deleteItem", id });
    } catch (failure) {
      setError(describeError(failure));
    }
  }

  const folderActions = {
    userId,
    busy,
    unfiledCount: folders.unfiledItemCount,
    onMove: ({ itemId, folderId }: PersonalItem) =>
      setDialog({ type: "move", itemId, folderId }),
    onRemove: (id: string) => void removeItem(id),
    onRename: (folder: PersonalFolder) => setDialog({ type: "name", folder }),
    onDelete: (folder: PersonalFolder) => setDialog({ type: "delete", folder }),
  };

  return (
    <section className="mx-auto min-w-0 max-w-5xl rounded-lg bg-surface p-4 md:p-6">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="mb-1 text-2xl font-bold">自分専用の整理スペース</h1>
          <p className="text-sm text-text-muted">
            自分だけに見えます。ほかの人には影響しません。
          </p>
        </div>
        <Button
          disabled={busy}
          onClick={() => setDialog({ type: "name", folder: null })}
        >
          フォルダを作成
        </Button>
      </header>
      {notice !== null && (
        <Alert tone="info" role="status">
          {notice}
        </Alert>
      )}
      {error !== null && (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      )}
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
      {folders.query.isPending && <p role="status">フォルダを読み込み中です</p>}
      {folders.query.isSuccess &&
        (empty ? (
          <p>
            まだ登録したものがありません。対象の画面の「整理スペースに登録」から登録できます。
          </p>
        ) : (
          <div className="grid gap-3">
            {folders.items.map((folder) => (
              <PersonalFolderSection
                key={folder.id}
                folder={folder}
                {...folderActions}
              />
            ))}
            {folders.hasMore && (
              <div>
                <Button
                  variant="secondary"
                  disabled={folders.query.isFetching}
                  onClick={() => void folders.showMore()}
                >
                  さらに表示
                </Button>
              </div>
            )}
            <PersonalFolderSection
              key={PERSONAL_UNFILED}
              folder={null}
              {...folderActions}
            />
          </div>
        ))}
      {dialog?.type === "name" && (
        <PersonalFolderNameDialog
          folder={dialog.folder}
          onClose={close}
          onSave={(name) =>
            change(
              dialog.folder === null
                ? { type: "create", name }
                : { type: "rename", id: dialog.folder.id, name },
            )
          }
        />
      )}
      {dialog?.type === "delete" && (
        <PersonalFolderDeleteDialog
          folder={dialog.folder}
          busy={busy}
          onClose={close}
          onDelete={() =>
            change({ type: "deleteFolder", id: dialog.folder.id })
          }
        />
      )}
      {dialog?.type === "move" && (
        <MoveItemDialog
          userId={userId}
          folderId={dialog.folderId}
          busy={busy}
          onClose={close}
          onMove={(folderId) =>
            change({ type: "move", id: dialog.itemId, folderId })
          }
        />
      )}
    </section>
  );
}
