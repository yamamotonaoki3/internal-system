import { NavLink } from "react-router";
import { Button } from "../../../components/Button";
import { useSession, useSignedInUserId } from "../../auth";
import { RoomLinkLabel } from "../../unread";
import type { FolderChannel } from "../api/channel-folder-api";
import { describeError } from "../describe-error";
import { folderDisplayRows } from "../folder-display-rows";
import { useChannelFolders } from "../hooks/useChannelFolders";
import { FolderChannelBrowseRow } from "./FolderChannelBrowseRow";

export type SidebarLinkProps = {
  linkClassName: (state: { isActive: boolean }) => string;
  onNavigate?: () => void;
};

type DisplayProps =
  | (SidebarLinkProps & {
      variant: "sidebar";
      unreadCounts?: ReadonlyMap<string, number>;
    })
  | { variant: "browse" };

type FolderedChannelListProps = DisplayProps & { scope: string };

function ChannelRows({
  channels,
  display,
  showEmpty,
}: {
  channels: FolderChannel[];
  display: DisplayProps;
  showEmpty?: boolean;
}) {
  if (showEmpty && channels.length === 0)
    return <p className="px-3 text-sm">チャンネルがありません</p>;

  return (
    <ul>
      {channels.map((channel) =>
        display.variant === "browse" ? (
          <FolderChannelBrowseRow key={channel.id} channel={channel} />
        ) : (
          <li key={channel.id}>
            <NavLink
              to={`/channels/${channel.id}`}
              className={display.linkClassName}
              onClick={display.onNavigate}
            >
              <RoomLinkLabel
                name={channel.name}
                count={
                  channel.joined
                    ? display.unreadCounts?.get(channel.id)
                    : undefined
                }
              />
            </NavLink>
          </li>
        ),
      )}
    </ul>
  );
}

function FolderHeading({
  name,
  variant,
}: {
  name: string;
  variant: DisplayProps["variant"];
}) {
  const Heading = variant === "sidebar" ? "p" : "h2";
  return (
    <Heading
      className={
        variant === "sidebar"
          ? "mb-2 px-3 text-xs font-bold text-text-muted"
          : "mb-2 text-lg font-bold"
      }
    >
      {name}
    </Heading>
  );
}

export function FolderedChannelList(props: FolderedChannelListProps) {
  const session = useSession();
  const signedInUserId = useSignedInUserId();
  const userId =
    session.data?.user.id === signedInUserId ? signedInUserId : undefined;
  // 社員の表示には管理用の応答を使わず、キャッシュも通常用に限定する。
  const list = useChannelFolders(userId, props.scope, "normal");
  return (
    <FolderedChannelListView
      {...props}
      list={list}
      userId={userId}
      sessionError={session.error}
    />
  );
}

export function FolderedChannelListView({
  list,
  userId,
  sessionError,
  ...props
}: DisplayProps & {
  list: ReturnType<typeof useChannelFolders>;
  userId: string | undefined;
  sessionError: Error | null;
}) {
  const error = sessionError ?? list.error;
  const alert =
    error !== null ? (
      <p role="alert" className="px-3 text-sm text-danger">
        {describeError(error)}
      </p>
    ) : null;
  if (userId === undefined || list.data === undefined)
    return (
      alert ?? (
        <p className="px-3 text-sm">
          {props.variant === "sidebar"
            ? "自部署のチャンネルを読み込み中です"
            : "読み込み中です"}
        </p>
      )
    );

  const { folders, unfiled } = folderDisplayRows(list.data.pages);
  folders.sort((a, b) => a.sortOrder - b.sortOrder);
  const announcements = unfiled.filter(
    (channel) => channel.purpose === "announcement",
  );
  const otherUnfiled = unfiled.filter(
    (channel) => channel.purpose !== "announcement",
  );
  if (folders.length === 0 && unfiled.length === 0 && !list.hasNextPage)
    return alert ?? <p className="px-3 text-sm">チャンネルはありません</p>;

  return (
    <div>
      {alert}
      <ChannelRows channels={announcements} display={props} />
      {folders.map((folder) => (
        <div key={folder.id} className="mb-4">
          <FolderHeading name={folder.name} variant={props.variant} />
          <ChannelRows channels={folder.channels} display={props} showEmpty />
        </div>
      ))}
      <FolderHeading name="フォルダなし" variant={props.variant} />
      <ChannelRows channels={otherUnfiled} display={props} showEmpty />
      {list.hasNextPage && (
        <Button
          variant="ghost"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {props.variant === "sidebar"
            ? "自部署のチャンネルをさらに表示"
            : "さらに表示"}
        </Button>
      )}
    </div>
  );
}
