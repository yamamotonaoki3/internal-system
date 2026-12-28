// サイドバーの「参加中のチャンネル」。取得に失敗しても、枠全体は壊さず、このセクションの中にエラーを出す。
import { NavLink } from "react-router";
import { describeError } from "../describe-error";
import {
  RoomLinkLabel,
  UnreadCountsError,
  useUnreadCounts,
} from "../../unread";
import { useJoinedChannels } from "../hooks/useJoinedChannels";

// リンクの見た目は、枠（app-shell）が決める。機能から枠を参照しないよう、呼び出し側から受け取る
type JoinedChannelsSectionProps = {
  linkClassName: (state: { isActive: boolean }) => string;
  onNavigate?: () => void;
  excludeDepartmentId?: string;
  excludeChannelIds?: ReadonlySet<string>;
  /** 確認済みの本人の所属（異動で替わったら一覧を取り直す） */
  departmentId?: string;
};

export function JoinedChannelsSection({
  linkClassName,
  onNavigate,
  excludeDepartmentId,
  excludeChannelIds,
  departmentId,
}: JoinedChannelsSectionProps) {
  const joined = useJoinedChannels(departmentId);
  const unread = useUnreadCounts();
  // 取得に失敗している間は、件数を出さない（古い件数を出し続けない）
  const counts = unread.isError ? undefined : unread.data;
  const items =
    joined.data?.pages
      .flatMap((page) => page.items)
      .filter(
        (channel) =>
          !excludeChannelIds?.has(channel.id) &&
          (excludeDepartmentId === undefined ||
            channel.departmentId !== excludeDepartmentId),
      ) ?? [];
  return (
    <div className="mb-4">
      <p className="mb-2 px-3 text-xs font-bold text-text-muted">
        参加中のチャンネル
      </p>
      {unread.isError && <UnreadCountsError />}
      {joined.isPending && <p className="px-3 text-sm">読み込み中です</p>}
      {joined.isError && (
        <p role="alert" className="px-3 text-sm text-danger">
          {describeError(joined.error)}
        </p>
      )}
      {joined.isSuccess && items.length === 0 && !joined.hasNextPage && (
        <p className="px-3 text-sm">参加中のチャンネルはありません</p>
      )}
      <ul>
        {items.map((channel) => (
          <li key={channel.id}>
            <NavLink
              to={`/channels/${channel.id}`}
              onClick={onNavigate}
              className={linkClassName}
            >
              <RoomLinkLabel
                name={channel.name}
                count={counts?.get(channel.roomId)}
              />
            </NavLink>
          </li>
        ))}
      </ul>
      {joined.hasNextPage && (
        <button
          type="button"
          className="px-3 text-sm text-primary underline"
          disabled={joined.isFetchingNextPage}
          // 取り直しの途中なら続きを取らない（既定では取り直しが取り消され、異動の前の行が残る）
          onClick={() => void joined.fetchNextPage({ cancelRefetch: false })}
        >
          さらに表示
        </button>
      )}
    </div>
  );
}
