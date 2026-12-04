import { Link } from "react-router";
import type { PersonalItem } from "../../../../../shared/personal-space-rules";
import { Button } from "../../../components/Button";
import { RowActionsMenu } from "../../../components/RowActionsMenu";
import { ATTACHMENT_ONLY_LABEL } from "../../../constants/message-labels";
import { useFolderDesktop } from "../../../hooks/useFolderDesktop";
import { formatMessageTime } from "../../../utils/format-time";
import { personalItemLink } from "../item-link";

const kindNames = {
  channel: "チャンネル",
  dm: "DM",
  case: "案件",
  message: "メッセージ",
  file: "ファイル",
};
const statusLabels = {
  deleted: { text: "削除済み", qualifier: "削除済みの" },
  inaccessible: { text: "閲覧できません", qualifier: "閲覧できない" },
  archived: { text: "アーカイブされました", qualifier: "アーカイブ済みの" },
};

function kindOf(item: PersonalItem): string {
  return item.targetType === "message" &&
    item.sourceStatus === "available" &&
    item.display.isReply
    ? "返信"
    : kindNames[item.targetType];
}

function displayOf(
  item: Extract<PersonalItem, { sourceStatus: "available" }>,
): { name: string; action: string; detail?: string; preview?: string } {
  switch (item.targetType) {
    case "channel":
      return {
        name: item.display.name,
        action: "開く",
        detail: item.display.visibility === "private" ? "非公開" : "公開",
      };
    case "dm":
      return {
        name: item.display.partnerDisplayName,
        action: "会話を開く",
        ...(item.display.partnerRetired ? { detail: "退職者" } : {}),
      };
    case "case":
      return {
        name: item.display.title,
        action: "案件を開く",
        detail: item.display.caseNumber,
      };
    case "message":
      return {
        name: item.display.roomName,
        action: item.display.isReply ? "返信へ移動" : "元の場所へ移動",
        detail: `${item.display.authorDisplayName}・${formatMessageTime(item.display.createdAt)}`,
        preview:
          item.display.excerpt ||
          (!item.display.hasBody && item.display.hasAttachments
            ? ATTACHMENT_ONLY_LABEL
            : undefined),
      };
    case "file":
      return {
        name: item.display.name,
        action: "添付元の投稿を開く",
        detail: item.display.roomName,
      };
  }
}

export function PersonalItemCard({
  item,
  busy,
  onMove,
  onRemove,
}: {
  item: PersonalItem;
  busy: boolean;
  onMove: () => void;
  onRemove: () => void;
}) {
  const desktop = useFolderDesktop();
  const kind = kindOf(item);
  const content = item.sourceStatus === "available" ? displayOf(item) : null;
  const status =
    item.sourceStatus === "available" ? null : statusLabels[item.sourceStatus];
  const subject = content?.name ?? `${status?.qualifier ?? ""}${kind}`;
  return (
    <li className="flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-md border border-border bg-surface p-3">
      <div className="min-w-0 flex-1 wrap-anywhere">
        <p className="text-sm font-bold text-text-muted">［{kind}］</p>
        {item.sourceStatus === "available" && content !== null ? (
          <>
            <p className="font-bold">{content.name}</p>
            {content.detail !== undefined && (
              <p className="text-sm text-text-muted">{content.detail}</p>
            )}
            {content.preview !== undefined && <p>{content.preview}</p>}
            <Link
              className="inline-flex min-h-11 items-center text-primary underline md:min-h-10"
              to={personalItemLink(item.destination)}
              aria-label={`${content.name}の${content.action}`}
            >
              {content.action}
            </Link>
          </>
        ) : (
          status !== null && <p>{status.text}</p>
        )}
      </div>
      {desktop ? (
        <div className="flex flex-wrap gap-1">
          <Button
            variant="ghost"
            disabled={busy}
            aria-label={`${subject}のフォルダを変える`}
            onClick={onMove}
          >
            フォルダを変える
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            aria-label={`${subject}の登録を解除`}
            onClick={onRemove}
          >
            登録を解除
          </Button>
        </div>
      ) : (
        <RowActionsMenu
          label={`${subject}の操作`}
          busy={busy}
          actions={[
            { label: "フォルダを変える", onSelect: onMove },
            { label: "登録を解除", onSelect: onRemove },
          ]}
        />
      )}
    </li>
  );
}
