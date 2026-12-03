import { useSignedInUserId } from "../../auth";
import { JoinedChannelsSection } from "../../channels";
import { useMyProfile } from "../../profile";
import type { SidebarLinkProps } from "./FolderedChannelList";
import { OwnDepartmentChannelsSection } from "./OwnDepartmentChannelsSection";

export function ChannelSidebarSections(props: SidebarLinkProps) {
  const userId = useSignedInUserId();
  const profile = useMyProfile();
  const departmentId =
    profile.isSuccess && profile.data.id === userId
      ? profile.data.department?.id
      : undefined;
  return (
    <>
      <OwnDepartmentChannelsSection {...props} />
      <JoinedChannelsSection {...props} excludeDepartmentId={departmentId} />
    </>
  );
}
