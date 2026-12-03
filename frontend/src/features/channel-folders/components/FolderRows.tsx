import { useId, useState, type RefObject } from "react";
import { Button } from "../../../components/Button";
import type {
  ChannelFolder,
  FolderChannel,
  MoveDirection,
} from "../api/channel-folder-api";
import { RowActionsMenu } from "../../../components/RowActionsMenu";

export type FolderWithChannels = ChannelFolder & { channels: FolderChannel[] };
export type FolderTarget = {
  action: "rename" | "delete";
  folder: ChannelFolder;
};

type ChannelRowsProps = {
  channels: FolderChannel[];
  desktop: boolean;
  folder?: ChannelFolder;
  busy?: boolean;
  onRemove?: (folderId: string, channelId: string) => void;
};

export function ChannelRows({
  channels,
  desktop,
  folder,
  busy,
  onRemove,
}: ChannelRowsProps) {
  if (channels.length === 0) return <p>チャンネルがありません</p>;
  return (
    <ul className="space-y-2">
      {channels.map((channel) => (
        <li key={channel.id} className="flex flex-wrap items-center gap-2">
          <div
            className={
              desktop
                ? "contents"
                : "flex min-w-0 flex-1 flex-wrap items-center gap-2"
            }
          >
            <span className="min-w-0 break-all">{channel.name}</span>
            <span className="text-sm text-text-muted">
              {channel.visibility === "private" ? "非公開" : "公開"}
            </span>
          </div>
          {folder !== undefined &&
            onRemove !== undefined &&
            (desktop ? (
              <Button
                variant="ghost"
                disabled={busy}
                aria-label={`チャンネル「${channel.name}」をフォルダ「${folder.name}」から外す`}
                onClick={() => onRemove(folder.id, channel.id)}
              >
                フォルダから外す
              </Button>
            ) : (
              <RowActionsMenu
                label={`チャンネル「${channel.name}」の操作`}
                busy={busy}
                actions={[
                  {
                    label: "フォルダから外す",
                    onSelect: () => onRemove(folder.id, channel.id),
                  },
                ]}
              />
            ))}
        </li>
      ))}
    </ul>
  );
}

type FolderRowsProps = {
  items: FolderWithChannels[];
  desktop: boolean;
  busy: boolean;
  hasNext: boolean;
  onSelect: (target: FolderTarget) => void;
  onRemove: (folderId: string, channelId: string) => void;
  onMove: (folder: ChannelFolder, direction: MoveDirection) => void;
  moveRefs: RefObject<Map<string, HTMLButtonElement>>;
};

type FolderRowProps = Omit<FolderRowsProps, "items" | "hasNext"> & {
  folder: FolderWithChannels;
  first: boolean;
  last: boolean;
};

function FolderRow({
  folder,
  desktop,
  busy,
  first,
  last,
  onSelect,
  onRemove,
  onMove,
  moveRefs,
}: FolderRowProps) {
  const [expanded, setExpanded] = useState(true);
  const contentId = useId();
  function moveRef(direction: MoveDirection, button: HTMLButtonElement | null) {
    if (button) moveRefs.current.set(`${folder.id}:${direction}`, button);
    else moveRefs.current.delete(`${folder.id}:${direction}`);
  }
  return (
    <section
      aria-label={`フォルダ「${folder.name}」`}
      className="min-w-0 rounded-md border border-border-strong p-4"
    >
      <div className="mb-3 flex items-start justify-between gap-2">
        <h2 className="min-w-0 text-lg font-bold break-all">
          {desktop ? (
            folder.name
          ) : (
            <Button
              variant="ghost"
              aria-expanded={expanded}
              aria-controls={contentId}
              onClick={() => setExpanded((previous) => !previous)}
            >
              {folder.name}
              <span className="block text-sm font-normal">
                {expanded ? "開いています" : "閉じています"}
              </span>
            </Button>
          )}
        </h2>
        {!desktop && (
          <RowActionsMenu
            label={`フォルダ「${folder.name}」の操作`}
            busy={busy}
            buttonRef={(button) => {
              // 狭い幅では、並べ替え後も操作元のメニューボタンへ戻す。
              moveRef("up", button);
              moveRef("down", button);
            }}
            actions={[
              {
                label: "名前を変更",
                onSelect: () => onSelect({ action: "rename", folder }),
              },
              {
                label: "削除",
                onSelect: () => onSelect({ action: "delete", folder }),
              },
              {
                label: "上へ",
                disabled: first,
                onSelect: () => onMove(folder, "up"),
              },
              {
                label: "下へ",
                disabled: last,
                onSelect: () => onMove(folder, "down"),
              },
            ]}
          />
        )}
      </div>
      <div id={contentId} hidden={!desktop && !expanded}>
        <ChannelRows
          channels={folder.channels}
          desktop={desktop}
          folder={folder}
          busy={busy}
          onRemove={onRemove}
        />
      </div>
      {desktop && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            aria-label={`フォルダ「${folder.name}」の名前を変更`}
            onClick={() => onSelect({ action: "rename", folder })}
          >
            名前を変更
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            aria-label={`フォルダ「${folder.name}」を削除`}
            onClick={() => onSelect({ action: "delete", folder })}
          >
            削除
          </Button>
          <Button
            variant="secondary"
            disabled={busy || first}
            aria-label={`フォルダ「${folder.name}」を上へ`}
            ref={(button) => moveRef("up", button)}
            onClick={() => onMove(folder, "up")}
          >
            上へ
          </Button>
          <Button
            variant="secondary"
            disabled={busy || last}
            aria-label={`フォルダ「${folder.name}」を下へ`}
            ref={(button) => moveRef("down", button)}
            onClick={() => onMove(folder, "down")}
          >
            下へ
          </Button>
        </div>
      )}
    </section>
  );
}

export function FolderRows({ items, hasNext, ...props }: FolderRowsProps) {
  return (
    <div className="space-y-4">
      {items.map((folder, index) => (
        <FolderRow
          key={folder.id}
          folder={folder}
          first={index === 0}
          last={index === items.length - 1 && !hasNext}
          {...props}
        />
      ))}
    </div>
  );
}
