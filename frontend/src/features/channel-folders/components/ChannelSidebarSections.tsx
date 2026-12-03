import { JoinedChannelsSection } from "../../channels";
import { useChannelFolders } from "../hooks/useChannelFolders";
import { useOwnDepartment } from "../hooks/useOwnDepartment";
import type { SidebarLinkProps } from "./FolderedChannelList";
import { OwnDepartmentChannelsSection } from "./OwnDepartmentChannelsSection";

export function ChannelSidebarSections(props: SidebarLinkProps) {
  const { userId, department } = useOwnDepartment();
  const folders = useChannelFolders(userId, department?.id ?? "", "normal");
  // 自部署の一覧が描けるまで、参加中の欄にリンクを残す。
  const departmentId =
    userId !== undefined && folders.data !== undefined
      ? department?.id
      : undefined;
  return (
    <>
      <OwnDepartmentChannelsSection {...props} />
      <JoinedChannelsSection {...props} excludeDepartmentId={departmentId} />
    </>
  );
}
