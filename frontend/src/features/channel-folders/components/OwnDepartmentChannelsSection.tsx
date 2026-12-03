import { NavLink } from "react-router";
import { useSession, useSignedInUserId } from "../../auth";
import { useMyProfile } from "../../profile";
import { useUnreadCounts } from "../../unread";
import { describeError } from "../describe-error";
import { useChannelFolders } from "../hooks/useChannelFolders";
import {
  FolderedChannelList,
  type SidebarLinkProps,
} from "./FolderedChannelList";

export function OwnDepartmentChannelsSection(props: SidebarLinkProps) {
  const session = useSession();
  const userId = useSignedInUserId();
  const profile = useMyProfile();
  if (session.isError || profile.isError)
    return (
      <div className="mb-4">
        <p role="alert" className="px-3 text-sm text-danger">
          {describeError(session.error ?? profile.error)}
        </p>
      </div>
    );
  if (
    userId === undefined ||
    session.data?.user.id !== userId ||
    profile.isPending ||
    profile.data.id !== userId
  )
    return <p className="px-3 text-sm">自部署のチャンネルを読み込み中です</p>;
  if (profile.data.department === null) return null;
  return (
    <DepartmentChannels
      key={userId}
      {...props}
      userId={userId}
      department={profile.data.department}
    />
  );
}

function DepartmentChannels({
  userId,
  department,
  linkClassName,
  onNavigate,
}: SidebarLinkProps & {
  userId: string;
  department: { id: string; name: string };
}) {
  const folders = useChannelFolders(userId, department.id, "normal");
  const unread = useUnreadCounts();
  const counts = unread.isError ? undefined : unread.data;
  return (
    <div className="mb-4">
      <p className="mb-2 px-3 text-xs font-bold text-text-muted">
        {`自部署のチャンネル（${department.name}）`}
      </p>
      <FolderedChannelList
        scope={department.id}
        variant="sidebar"
        linkClassName={linkClassName}
        onNavigate={onNavigate}
        unreadCounts={counts}
      />
      {folders.isSuccess && folders.data.pages[0].canManage && (
        <NavLink
          to={`/channel-folders?scope=${encodeURIComponent(department.id)}`}
          className={linkClassName}
          onClick={onNavigate}
        >
          フォルダを管理
        </NavLink>
      )}
    </div>
  );
}
