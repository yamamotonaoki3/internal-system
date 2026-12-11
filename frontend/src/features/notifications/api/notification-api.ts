// API 層：通知の一覧・未読数・既読の通信はここに書く。共通の apiClient（services/）を使う（C-46）。
import { z } from "zod";
import { apiClient } from "../../../services/api-client";

const notificationItemSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  roomId: z.string().nullable(),
  messageId: z.string().nullable(),
  targetId: z.string().nullable(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
  // channel.archived の行だけ、その回のアーカイブの理由（#143）
  reason: z.string().nullable(),
  // チャンネルについての通知で、そのチャンネルが今アーカイブ中か（#143）
  roomArchived: z.boolean(),
  roomDeleted: z.boolean(),
});
const notificationPageSchema = z.object({
  items: z.array(notificationItemSchema),
  nextCursor: z.string().nullable(),
});
const unreadCountSchema = z.object({ count: z.number().int().min(0) });

export type NotificationItem = z.infer<typeof notificationItemSchema>;
export type NotificationPage = z.infer<typeof notificationPageSchema>;

export async function fetchNotifications(
  cursor?: string,
): Promise<NotificationPage> {
  const response = await apiClient.get("/me/notifications", {
    params: { cursor },
  });
  return notificationPageSchema.parse(response.data);
}

export async function fetchUnreadNotificationCount(): Promise<number> {
  const response = await apiClient.get("/me/notifications/unread-count");
  return unreadCountSchema.parse(response.data).count;
}

/** 1件を既読にし、押した時点の部屋の状態を含む最新の通知を返す */
export async function markNotificationRead(
  notificationId: string,
): Promise<NotificationItem> {
  const response = await apiClient.post(
    `/me/notifications/${encodeURIComponent(notificationId)}/read`,
  );
  return notificationItemSchema.parse(response.data);
}

export async function markAllNotificationsRead(): Promise<void> {
  await apiClient.post("/me/notifications/read-all");
}
