import { Link } from "react-router";
import type { PersonalItem } from "../../../../../shared/personal-space-rules";
import { Button } from "../../../components/Button";
import { RowActionsMenu } from "../../../components/RowActionsMenu";
import { useFolderDesktop } from "../../../hooks/useFolderDesktop";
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

type RetiredTarget = "message" | "file";
type AvailableItem = Exclude<
  Extract<PersonalItem, { sourceStatus: "available" }>,
  { targetType: RetiredTarget }
>;

function isRetiredKind(
  item: PersonalItem,
): item is PersonalItem & { targetType: RetiredTarget } {
  return item.targetType === "message" || item.targetType === "file";
}

function displayOf(item: AvailableItem): {
  name: string;
  action: string;
  detail?: string;
} {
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
  const retired = isRetiredKind(item);
  const kind = kindNames[item.targetType];
  const content =
    !retired && item.sourceStatus === "available" ? displayOf(item) : null;
  const status =
    item.sourceStatus === "available" ? null : statusLabels[item.sourceStatus];
  const subject = retired
    ? `登録できなくなった${kind}`
    : (content?.name ?? `${status?.qualifier ?? ""}${kind}`);
  return (
    <li className="flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-md border border-border bg-surface p-3">
      <div className="min-w-0 flex-1 wrap-anywhere">
        <p className="text-sm font-bold text-text-muted">［{kind}］</p>
        {retired ? (
          <p>この種類は登録できなくなりました</p>
        ) : item.sourceStatus === "available" && content !== null ? (
          <>
            <p className="font-bold">{content.name}</p>
            {content.detail !== undefined && (
              <p className="text-sm text-text-muted">{content.detail}</p>
            )}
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
      <PersonalItemActions
        subject={subject}
        busy={busy}
        onMove={retired ? undefined : onMove}
        onRemove={onRemove}
      />
    </li>
  );
}

function PersonalItemActions({
  subject,
  busy,
  onMove,
  onRemove,
}: {
  subject: string;
  busy: boolean;
  onMove?: () => void;
  onRemove: () => void;
}) {
  const desktop = useFolderDesktop();
  const removeLabel = `${subject}の登録を解除`;
  if (!desktop) {
    const removeAction = { label: "登録を解除", onSelect: onRemove };
    return (
      <RowActionsMenu
        label={onMove === undefined ? removeLabel : `${subject}の操作`}
        busy={busy}
        actions={
          onMove === undefined
            ? [removeAction]
            : [{ label: "フォルダを変える", onSelect: onMove }, removeAction]
        }
      />
    );
  }
  return (
    <div className="flex flex-wrap gap-1">
      {onMove !== undefined && (
        <Button
          variant="ghost"
          disabled={busy}
          aria-label={`${subject}のフォルダを変える`}
          onClick={onMove}
        >
          フォルダを変える
        </Button>
      )}
      <Button
        variant="ghost"
        disabled={busy}
        aria-label={removeLabel}
        onClick={onRemove}
      >
        登録を解除
      </Button>
    </div>
  );
}
