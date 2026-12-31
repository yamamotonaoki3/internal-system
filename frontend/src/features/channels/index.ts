// チャンネルの機能の公開部分。ほかの層（pages・app-shell）は、ここだけを通して使う。
export { channelKeys } from "./api/query-keys";
export {
  CHANNEL_ACCESS_LOST_STATE,
  CHANNEL_ARCHIVED_STATE,
  ChannelAccessDeniedNotice,
  ChannelDetailView,
} from "./components/ChannelDetailView";
export { ChannelList } from "./components/ChannelList";
export { DepartmentFilter } from "./components/DepartmentFilter";
export { JoinedChannelsSection } from "./components/JoinedChannelsSection";
export { useJoinChannel } from "./hooks/useJoinChannel";
export { cancelFirstOtherAnnouncements } from "./hooks/cancel-first-other-announcements";
export { OtherDepartmentSection } from "./components/OtherDepartmentSection";
export { useOtherDepartmentAnnouncements } from "./hooks/useOtherDepartmentAnnouncements";
// #143-b の S-39・S-38 が使う管理の部品
export { ChannelArchiveDialog } from "./components/ChannelArchiveDialog";
// #501：書き込み中の人数の取得につないだアーカイブの確認（S-05・S-39）
export { ConnectedChannelArchiveDialog } from "./components/ConnectedChannelArchiveDialog";
export { ChannelManageMenu } from "./components/ChannelManageMenu";
export { ChannelRestoreDialog } from "./components/ChannelRestoreDialog";
export { ChannelPurgeDialog } from "./components/ChannelPurgeDialog";
// #143-b：S-39（チャンネル管理）・S-38（アーカイブ）
export type {
  AdminChannel,
  ChannelDetail,
  AdminChannelFilter,
  AdminChannelState,
  ArchivedChannel,
} from "./api/channel-api";
export { AdminChannelTable } from "./components/AdminChannelTable";
export { ArchivedChannelTable } from "./components/ArchivedChannelTable";
export type { ChannelManageAction } from "./components/ChannelManageMenu";
export { describeError, isApiError } from "./describe-error";
export { useAdminChannels } from "./hooks/useAdminChannels";
export { useChannelManageTargets } from "./hooks/useChannelManageTargets";
export { ChannelAdminAccessGuard } from "./components/ChannelAdminAccessGuard";
export { useArchivedChannels } from "./hooks/useArchivedChannels";
export { useConfirmedChannelName } from "./hooks/useConfirmedChannelName";
