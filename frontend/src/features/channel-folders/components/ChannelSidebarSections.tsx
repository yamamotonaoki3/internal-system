import { JoinedChannelsSection } from "../../channels";
import type { ChannelFolderPage } from "../api/channel-folder-api";
import { folderDisplayRows } from "../folder-display-rows";
import { useOwnDepartment } from "../hooks/useOwnDepartment";
import type { SidebarLinkProps } from "./FolderedChannelList";
import { OwnDepartmentChannelsView } from "./OwnDepartmentChannelsSection";

function displayedChannelIds(pages: readonly ChannelFolderPage[]) {
  const { folders, unfiled } = folderDisplayRows(pages);
  const channels = folders.flatMap((folder) => folder.channels).concat(unfiled);
  return new Set(channels.map((channel) => channel.id));
}

export function ChannelSidebarSections(props: SidebarLinkProps) {
  const ownDepartment = useOwnDepartment();
  const { department, folderList } = ownDepartment;
  // 両欄で同じ取得結果を使い、リンクの追加と除外を同じ描画で行う。
  const channelIds =
    department && folderList.data
      ? displayedChannelIds(folderList.data.pages)
      : undefined;
  return (
    <>
      <OwnDepartmentChannelsView {...props} ownDepartment={ownDepartment} />
      <JoinedChannelsSection {...props} excludeChannelIds={channelIds} />
    </>
  );
}
