// メッセージの機能の公開部分。ほかの機能（channels・threads など）は、ここだけを通して使う。
export {
  changeRequestKeys,
  emergencyDeletionDetailKeys,
  messageKeys,
  messageMutationKeys,
} from "./api/query-keys";
export {
  attachmentUrl,
  roomMessageSchema,
  type RoomMessage,
} from "./api/message-api";
export { ATTACHMENT_ONLY_LABEL } from "./attachment-only-label";
export { isChannelDeletedError } from "./describe-error";
export { confirmAnnouncementMessageDeleted } from "./hooks/announcement-cache";
export {
  captureSession,
  isSameSession,
} from "./hooks/replace-message-reactions";
export type { AttachmentPublicationConfig } from "./components/AttachmentList";
export {
  RoomMessages,
  RoomMessagesContent,
  useRoomRead,
} from "./components/RoomMessages";
export {
  ThreadReplies,
  type RenderReplyAction,
  type ThreadReplyActionContext,
} from "./components/ThreadReplies";
export { usePostMessage } from "./hooks/usePostMessage";
export { formatAttachmentSize } from "./format-size";
export { formatMessageTime } from "./format-time";
export { MESSAGE_POLL_INTERVAL_MS } from "./polling";
export type { ThreadRepliesData } from "./hooks/useThreadReplies";
export { AnnouncementModerationProvider } from "./components/AnnouncementModerationProvider";
export {
  ChangeRequestMarksNotice,
  RoomChangeRequestsProvider,
} from "./components/RoomChangeRequestsProvider";
export {
  discardOnListDenial,
  forgetListRows,
  forgetRoomMessages,
  useCachedListData,
  useRoomReadDenial,
} from "./hooks/forget-room-content";
