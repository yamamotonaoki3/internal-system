// S-14 の一覧。読み込み中・エラー・なし・ありの4つの状態を出し分ける。
// 移動先のある通知は、押すと既読にしてから移動する（既読に失敗したら移動せず、エラーを出す）。移動先のない未読は「既読にする」ボタンで既読にする。
// チャンネルがアーカイブ中の通知（roomArchived。アーカイブの通知は常に）は、押すと既読にして、移動せずに「このチャンネルはアーカイブされました」を出す（#143・3-4 AC-5）。
import { useState } from "react";
import { useNavigate } from "react-router";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import {
  UnreadRoomList,
  useMarkAllRoomsRead,
  useUnreadRoomSummaries,
} from "../unread";
import type { NotificationItem } from "./api/notification-api";
import { describeError } from "./describe-error";
import { useMarkAllNotificationsRead } from "./hooks/useMarkAllNotificationsRead";
import { useMarkNotificationRead } from "./hooks/useMarkNotificationRead";
import { useNotifications } from "./hooks/useNotifications";
import {
  describeNotification,
  NOTIFICATION_VIEWS,
  type NotificationView,
} from "./notification-views";

type NotificationListProps = {
  /** 種類ごとの文言・移動先の対応表。既定は本番の対応表 */
  views?: Readonly<Record<string, NotificationView>>;
};

/** アーカイブ中のチャンネルについての通知か（アーカイブの通知は常に） */
function isArchived(item: NotificationItem): boolean {
  return (
    item.kind === "channel.archived" ||
    item.kind === "case.archived" ||
    item.roomArchived
  );
}

/** 案件についての通知か（アーカイブ中の知らせの文言を「案件」にする） */
function isCaseNotice(item: NotificationItem): boolean {
  return item.kind.startsWith("case.");
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("ja-JP", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

export function NotificationList({
  views = NOTIFICATION_VIEWS,
}: NotificationListProps) {
  const notifications = useNotifications();
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  const markAllRooms = useMarkAllRoomsRead();
  const { rooms } = useUnreadRoomSummaries();
  const navigate = useNavigate();
  const [roomNotice, setRoomNotice] = useState<{
    id: string;
    text: string;
  } | null>(null);

  const items = notifications.isSuccess
    ? notifications.data.pages.flatMap((page) => page.items)
    : [];

  function markAll() {
    if (notifications.isSuccess) markAllRead.mutate();
    if (rooms.length > 0)
      markAllRooms.mutate(
        rooms.map(({ roomId, latestMessageId }) => ({
          roomId,
          lastReadMessageId: latestMessageId,
        })),
      );
  }

  // 押した時点の状態を、既読の API の応答（未読・既読のどちらでも送る）で確かめてから、移動するか・アーカイブされたと知らせるかを決める（#143）。
  // 一覧を取った後にアーカイブされても移らない。既読に失敗したら移動せず、markRead.error を下のアラートに出す
  function open(item: NotificationItem) {
    markRead.mutate(item.id, {
      onSuccess: (latest) => {
        if (latest.roomDeleted || isArchived(latest)) {
          setRoomNotice({
            id: latest.id,
            text: latest.roomDeleted
              ? "このチャンネルは削除済みです"
              : isCaseNotice(latest)
                ? "この案件はアーカイブされました"
                : "このチャンネルはアーカイブされました",
          });
          return;
        }
        const { to } = describeNotification(latest, views);
        if (to !== null) void navigate(to);
      },
    });
  }

  function renderNotifications() {
    if (notifications.isPending) return <p role="status">読み込み中です</p>;
    if (notifications.isError)
      return (
        <Alert tone="error" role="alert">
          {describeError(notifications.error)}
        </Alert>
      );
    if (items.length === 0) return <p>新しい通知はありません</p>;
    return (
      <>
        <ul className="mb-4" aria-label="通知の一覧">
          {items.map((item) => {
            const { label, to } = describeNotification(item, views);
            const unread = item.readAt === null;
            const archived = isArchived(item);
            const summary = (
              <>
                <span className="font-bold">{label}</span>{" "}
                <time dateTime={item.createdAt} className="text-text-muted">
                  {formatTime(item.createdAt)}
                </time>
                {unread && <span className="text-danger"> 未読</span>}
              </>
            );
            return (
              <li key={item.id} className="border-b border-border py-2">
                {to === null && !item.roomDeleted && !archived ? (
                  <div className="flex items-center justify-between gap-3">
                    <p>{summary}</p>
                    {unread && (
                      <Button
                        variant="ghost"
                        disabled={markRead.isPending}
                        onClick={() => markRead.mutate(item.id)}
                      >
                        既読にする
                      </Button>
                    )}
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    disabled={markRead.isPending}
                    onClick={() => open(item)}
                  >
                    {summary}
                    {(item.roomDeleted || archived) && (
                      <span className="text-text-muted">
                        {item.roomDeleted
                          ? "（削除済み）"
                          : "（アーカイブされました）"}
                      </span>
                    )}
                  </Button>
                )}
                {roomNotice?.id === item.id && (
                  <p role="status" className="mt-1">
                    {roomNotice.text}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        {notifications.hasNextPage && (
          <Button
            variant="secondary"
            disabled={notifications.isFetchingNextPage}
            onClick={() => void notifications.fetchNextPage()}
          >
            さらに表示
          </Button>
        )}
      </>
    );
  }

  const notificationWriteError = markRead.error ?? markAllRead.error;
  return (
    <>
      {(items.length > 0 || rooms.length > 0) && (
        <div className="mb-4">
          <Button
            variant="secondary"
            disabled={markAllRead.isPending || markAllRooms.isPending}
            onClick={markAll}
          >
            すべて既読にする
          </Button>
        </div>
      )}
      {notificationWriteError !== null && (
        <Alert tone="error" role="alert">
          {describeError(notificationWriteError)}
        </Alert>
      )}
      {markAllRooms.error !== null && (
        <Alert tone="error" role="alert">
          {describeError(markAllRooms.error)}
        </Alert>
      )}
      <UnreadRoomList />
      {renderNotifications()}
    </>
  );
}
