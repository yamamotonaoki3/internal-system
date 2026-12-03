import { NavLink } from "react-router";
import { useUnreadCounts } from "../../unread";
import { describeError } from "../describe-error";
import { useOwnDepartment } from "../hooks/useOwnDepartment";
import {
  FolderedChannelListView,
  type SidebarLinkProps,
} from "./FolderedChannelList";

export function OwnDepartmentChannelsSection(props: SidebarLinkProps) {
  const ownDepartment = useOwnDepartment();
  return <OwnDepartmentChannelsView {...props} ownDepartment={ownDepartment} />;
}

type OwnDepartment = ReturnType<typeof useOwnDepartment>;

export function OwnDepartmentChannelsView({
  ownDepartment,
  ...props
}: SidebarLinkProps & { ownDepartment: OwnDepartment }) {
  const { userId, department, folderList, sessionError, profileError } =
    ownDepartment;
  if (userId === undefined || department === null) {
    const error = sessionError ?? profileError;
    if (error !== null)
      return (
        <div className="mb-4">
          <p role="alert" className="px-3 text-sm text-danger">
            {describeError(error)}
          </p>
        </div>
      );
    return userId === undefined ? (
      <p className="px-3 text-sm">自部署のチャンネルを読み込み中です</p>
    ) : null;
  }
  return (
    <DepartmentChannels
      key={userId}
      {...props}
      userId={userId}
      department={department}
      folderList={folderList}
      sessionError={sessionError}
      profileError={profileError}
    />
  );
}

function DepartmentChannels({
  userId,
  department,
  folderList,
  sessionError,
  profileError,
  linkClassName,
  onNavigate,
}: SidebarLinkProps & {
  userId: string;
  department: { id: string; name: string };
  folderList: OwnDepartment["folderList"];
  sessionError: Error | null;
  profileError: Error | null;
}) {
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
      <FolderedChannelListView
        list={folderList}
        userId={userId}
        sessionError={sessionError}
        variant="sidebar"
        linkClassName={linkClassName}
        onNavigate={onNavigate}
        unreadCounts={counts}
      />
      {folderList.isSuccess && folderList.data.pages[0].canManage && (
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
