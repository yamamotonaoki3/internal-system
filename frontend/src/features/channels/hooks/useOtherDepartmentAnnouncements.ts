// サイドバーの「他部署」の欄の一覧。
import { useInfiniteQuery } from "@tanstack/react-query";
import { fetchOtherDepartmentAnnouncements } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";

/**
 * 本人と所属を確かめるまで取得しない。`useChannels` と違い、所属が変わったときに前の一覧を見せない（keepPreviousData を使わない）。
 * rows は画面に出す行で、参加中の欄からはこの行だけを除く。
 * 先頭のページを読んだ後の改名で、同じチャンネルが後のページにも来ることがある。後に読んだ（新しい）行だけを、その並びの位置に出す
 */
export function useOtherDepartmentAnnouncements(
  userId: string | undefined,
  departmentId: string | undefined,
) {
  const enabled = userId !== undefined && departmentId !== undefined;
  const list = useInfiniteQuery({
    queryKey: channelKeys.otherAnnouncements(userId ?? "", departmentId ?? ""),
    queryFn: ({ pageParam, signal }) =>
      fetchOtherDepartmentAnnouncements(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    retry: false,
  });
  // 認証が失効した応答を受けた後は、通信の失敗と違い、読み込み済みの行を使わない
  const signedOut = isApiError(list.error) && list.error.status === 401;
  const items =
    enabled && !signedOut
      ? (list.data?.pages.flatMap((page) => page.items) ?? [])
      : [];
  const lastIndex = new Map(items.map((channel, index) => [channel.id, index]));
  const rows = items.filter(
    (channel, index) =>
      lastIndex.get(channel.id) === index &&
      channel.departmentId !== departmentId,
  );
  return { list, rows, visible: enabled && !signedOut };
}
