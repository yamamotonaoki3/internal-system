import {
  JoinedChannelsSection,
  OtherDepartmentSection,
  useOtherDepartmentAnnouncements,
} from "../../channels";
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
  const others = useOtherDepartmentAnnouncements(
    ownDepartment.userId,
    department?.id,
  );
  // 各欄で同じ取得結果を使い、リンクの追加と除外を同じ描画で行う。
  const channelIds = new Set(
    department && folderList.data
      ? displayedChannelIds(folderList.data.pages)
      : [],
  );
  for (const channel of others.rows) channelIds.add(channel.id);
  return (
    <>
      <OwnDepartmentChannelsView {...props} ownDepartment={ownDepartment} />
      <JoinedChannelsSection
        {...props}
        excludeChannelIds={channelIds}
        departmentId={department?.id}
      />
      <OtherDepartmentSection {...props} {...others} />
    </>
  );
}
