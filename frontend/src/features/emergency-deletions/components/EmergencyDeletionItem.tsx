import type { MouseEvent, ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "../../../components/Button";
import { ATTACHMENT_ONLY_LABEL } from "../../messages";
import { threadPostHref } from "../../threads";
import type { EmergencyDeletionItemData } from "../api/emergency-deletion-api";
import { emergencyDeletionStatusLabels } from "../labels";

function DateTime({ value }: { value: string }) {
  return (
    <time dateTime={value}>{new Date(value).toLocaleString("ja-JP")}</time>
  );
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <td className="block px-3 py-2 align-top md:table-cell">
      <span className="block font-bold md:hidden" aria-hidden="true">
        {label}
      </span>
      {children}
    </td>
  );
}

export function EmergencyDeletionItem({
  item,
  review,
  pending,
  onDecide,
}: {
  item: EmergencyDeletionItemData;
  review: boolean;
  pending: boolean;
  onDecide: (
    action: "approve" | "reject",
    item: EmergencyDeletionItemData,
    event: MouseEvent<HTMLButtonElement>,
  ) => void;
}) {
  const { message } = item;
  const excerpt =
    message.body === null || message.body === ""
      ? ATTACHMENT_ONLY_LABEL
      : message.body.slice(0, 120);
  const name = `${item.requestedBy.displayName}の申請（${message.deleted ? "削除された投稿" : excerpt}）`;
  const decided = item.status === "approved" || item.status === "rejected";
  return (
    <tr className="block rounded-md border border-border-strong md:table-row md:rounded-none">
      <Cell label="申請日時">
        <DateTime value={item.createdAt} />
      </Cell>
      <Cell label="チャンネル">{message.channelName}</Cell>
      <Cell label="投稿者">{message.author.displayName}</Cell>
      {review && <Cell label="申請者">{item.requestedBy.displayName}</Cell>}
      <Cell label="状態">{emergencyDeletionStatusLabels[item.status]}</Cell>
      <Cell label="投稿">
        <p className="wrap-anywhere whitespace-pre-wrap">
          {message.deleted ? "削除されました" : excerpt}
        </p>
        <Link
          className="underline"
          to={threadPostHref({
            roomId: message.channelId,
            parentMessageId: message.parentMessageId,
            messageId: message.id,
          })}
        >
          投稿を開く
        </Link>
      </Cell>
      <Cell label="申請の理由">
        <p className="wrap-anywhere whitespace-pre-wrap">{item.reason}</p>
      </Cell>
      <Cell label="却下の理由">
        {item.status === "rejected" && (
          <p className="wrap-anywhere whitespace-pre-wrap">
            {item.rejectReason ?? "理由なし"}
          </p>
        )}
      </Cell>
      <Cell label="処理した人と日時">
        {decided && (
          <>
            {item.decidedBy?.displayName}
            {item.decidedAt !== null && (
              <p>
                <DateTime value={item.decidedAt} />
              </p>
            )}
          </>
        )}
      </Cell>
      {review && (
        <Cell label="決裁">
          {item.status === "pending" && (
            <div className="flex flex-wrap gap-2">
              <Button
                aria-label={`承認 ${name}`}
                aria-disabled={pending}
                onClick={(event) => onDecide("approve", item, event)}
              >
                承認
              </Button>
              <Button
                variant="danger"
                aria-label={`却下 ${name}`}
                aria-disabled={pending}
                onClick={(event) => onDecide("reject", item, event)}
              >
                却下
              </Button>
            </div>
          )}
        </Cell>
      )}
    </tr>
  );
}
