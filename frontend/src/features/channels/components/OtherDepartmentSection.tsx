// サイドバーの「他部署」の欄（7-2 AC-5①②）。取得は呼び出し側が持つ（参加中の欄から除く行を、同じ描画でそろえるため）。
import { NavLink } from "react-router";
import { Button } from "../../../components/Button";
import { RoomLinkLabel, useUnreadCounts } from "../../unread";
import { describeError } from "../describe-error";
import type { useOtherDepartmentAnnouncements } from "../hooks/useOtherDepartmentAnnouncements";

// 取り直しの途中に続きを取ると、既定では取り直しが取り消され、参加・無効化の反映が次の取り直しまで遅れる。
// ボタンを止める描画より先にクリックが届くことがあるため、無効にするだけでなく、取り直しの途中なら続きを取らない
const KEEP_REFETCH = { cancelRefetch: false } as const;

type OtherDepartmentSectionProps = ReturnType<
  typeof useOtherDepartmentAnnouncements
> & {
  linkClassName: (state: { isActive: boolean }) => string;
  onNavigate?: () => void;
};

export function OtherDepartmentSection({
  list,
  rows,
  visible,
  linkClassName,
  onNavigate,
}: OtherDepartmentSectionProps) {
  const unread = useUnreadCounts();
  // 取得に失敗している間は、件数を出さない（案内は「参加中のチャンネル」の欄が出す）
  const counts = unread.isError ? undefined : unread.data;
  if (!visible) return null;
  return (
    <div className="mb-4">
      <p className="mb-2 px-3 text-xs font-bold text-text-muted">他部署</p>
      {list.isPending && <p className="px-3 text-sm">読み込み中です</p>}
      {list.isError && (
        <p role="alert" className="px-3 text-sm text-danger">
          {describeError(list.error)}
        </p>
      )}
      {list.isSuccess && rows.length === 0 && !list.hasNextPage && (
        <p className="px-3 text-sm">他部署のお知らせはありません</p>
      )}
      <ul>
        {rows.map((channel) => (
          <li key={channel.id}>
            <NavLink
              to={`/channels/${channel.id}`}
              onClick={onNavigate}
              className={linkClassName}
            >
              <RoomLinkLabel
                name={
                  channel.departmentIsActive
                    ? channel.name
                    : `${channel.name}（無効）`
                }
                count={channel.joined ? counts?.get(channel.roomId) : undefined}
              />
            </NavLink>
          </li>
        ))}
      </ul>
      {list.isError && (
        <Button
          variant="ghost"
          disabled={list.isFetching}
          onClick={() =>
            void (list.isFetchNextPageError
              ? list.fetchNextPage(KEEP_REFETCH)
              : list.refetch())
          }
        >
          もう一度読み込む
        </Button>
      )}
      {list.hasNextPage && !list.isError && (
        <Button
          variant="ghost"
          disabled={list.isFetching}
          onClick={() => void list.fetchNextPage(KEEP_REFETCH)}
        >
          他部署のお知らせをさらに表示
        </Button>
      )}
    </div>
  );
}
