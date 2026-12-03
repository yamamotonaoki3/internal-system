import { NavLink } from "react-router";
import { useUnreadCounts } from "../../unread";
import { describeError } from "../describe-error";
import { useChannelFolders } from "../hooks/useChannelFolders";
import { useOwnDepartment } from "../hooks/useOwnDepartment";
import {
  FolderedChannelList,
  type SidebarLinkProps,
} from "./FolderedChannelList";

export function OwnDepartmentChannelsSection(props: SidebarLinkProps) {
  const { userId, department, sessionError, profileError } = useOwnDepartment();
  if (userId === undefined) {
    const error = sessionError ?? profileError;
    if (error !== null)
      return (
        <div className="mb-4">
          <p role="alert" className="px-3 text-sm text-danger">
            {describeError(error)}
          </p>
        </div>
      );
    return <p className="px-3 text-sm">自部署のチャンネルを読み込み中です</p>;
  }
  if (department === null) return null;
  return (
    <DepartmentChannels
      key={userId}
      {...props}
      userId={userId}
      department={department}
      profileError={profileError}
    />
  );
}

function DepartmentChannels({
  userId,
  department,
  profileError,
  linkClassName,
  onNavigate,
}: SidebarLinkProps & {
  userId: string;
  department: { id: string; name: string };
  profileError: Error | null;
}) {
  const folders = useChannelFolders(userId, department.id, "normal");
  const unread = useUnreadCounts();
  const counts = unread.isError ? undefined : unread.data;
  return (
    <div className="mb-4">
      <p className="mb-2 px-3 text-xs font-bold text-text-muted">
        {`自部署のチャンネル（${department.name}）`}
      </p>
      {profileError !== null && (
        <p role="alert" className="px-3 text-sm text-danger">
          {describeError(profileError)}
        </p>
      )}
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
