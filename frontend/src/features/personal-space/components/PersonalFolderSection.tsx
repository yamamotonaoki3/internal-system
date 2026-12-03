import { useId, useState } from "react";
import type { PersonalItem } from "../../../../../shared/personal-space-rules";
import { PERSONAL_UNFILED } from "../../../../../shared/personal-space-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import type { PersonalFolder } from "../api/personal-space-api";
import { describeError } from "../describe-error";
import { usePersonalItems } from "../hooks/usePersonalItems";
import { PersonalItemCard } from "./PersonalItemCard";

type ItemActions = {
  onMove: (item: PersonalItem) => void;
  onRemove: (id: string) => void;
  busy: boolean;
};
const empty = "登録したものはありません";

function FolderItems({
  userId,
  folderId,
  busy,
  onMove,
  onRemove,
}: ItemActions & { userId: string; folderId: string }) {
  const { query, showMore } = usePersonalItems(userId, folderId);
  if (query.isError)
    return (
      <>
        <Alert tone="error" role="alert">
          {describeError(query.error)}
        </Alert>
        <Button
          variant="secondary"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          再試行
        </Button>
      </>
    );
  if (query.isPending) return <p role="status">登録したものを読み込み中です</p>;
  if (query.data.items.length === 0) return <p>{empty}</p>;
  return (
    <>
      <ul className="grid gap-2">
        {query.data.items.map((item) => (
          <PersonalItemCard
            key={item.itemId}
            item={item}
            busy={busy}
            onMove={() => onMove(item)}
            onRemove={() => onRemove(item.itemId)}
          />
        ))}
      </ul>
      {query.data.hasMore && (
        <div className="mt-3">
          <Button
            variant="secondary"
            disabled={query.isFetching}
            onClick={showMore}
          >
            さらに表示
          </Button>
        </div>
      )}
    </>
  );
}

export function PersonalFolderSection({
  folder,
  unfiledCount,
  userId,
  onRename,
  onDelete,
  ...actions
}: ItemActions & {
  folder: PersonalFolder | null;
  unfiledCount: number;
  userId: string;
  onRename: (folder: PersonalFolder) => void;
  onDelete: (folder: PersonalFolder) => void;
}) {
  const [open, setOpen] = useState(true);
  const contentId = useId();
  const name = folder?.name ?? "フォルダなし";
  const count = folder?.itemCount ?? unfiledCount;
  return (
    <section
      aria-label={name}
      className="rounded-lg border border-border p-3 md:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 text-lg font-bold">
          <Button
            variant="ghost"
            aria-expanded={open}
            aria-controls={contentId}
            onClick={() => setOpen(!open)}
          >
            <span className="wrap-anywhere">{name}</span>
            <span className="ml-2 text-sm text-text-muted">
              {count}件・{open ? "閉じる" : "開く"}
            </span>
          </Button>
        </h2>
        {folder !== null && (
          <div className="flex flex-wrap gap-1">
            <Button
              variant="ghost"
              disabled={actions.busy}
              aria-label={`${folder.name}の名前を変更`}
              onClick={() => onRename(folder)}
            >
              名前を変更
            </Button>
            <Button
              variant="ghost"
              disabled={actions.busy}
              aria-label={`${folder.name}のフォルダを削除`}
              onClick={() => onDelete(folder)}
            >
              フォルダを削除
            </Button>
          </div>
        )}
      </div>
      <div id={contentId} hidden={!open} className="mt-2">
        {open &&
          (count === 0 ? (
            <p>{empty}</p>
          ) : (
            <FolderItems
              userId={userId}
              folderId={folder?.id ?? PERSONAL_UNFILED}
              {...actions}
            />
          ))}
      </div>
    </section>
  );
}
