// 審査一覧（S-11）。状態ごとに別のキャッシュにする。画面を離れたら中身を残さない（gcTime: 0）。
// 403 FORBIDDEN は画面全体の資格の喪失として守りへ伝える（C-240 の 5。#506）。
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import {
  reportForbiddenRead,
  useManagementAccess,
} from "../../management-access";
import {
  fetchReviewChannelRequests,
  type RequestStatus,
} from "../api/channel-request-api";
import { channelRequestKeys } from "../api/query-keys";

export function useReviewChannelRequests(status: RequestStatus) {
  const { onForbidden } = useManagementAccess();
  return useInfiniteQuery({
    queryKey: channelRequestKeys.review(status),
    queryFn: ({ pageParam, signal }) =>
      reportForbiddenRead(
        fetchReviewChannelRequests(status, pageParam, signal),
        onForbidden,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // 状態を変えたとき、新しい一覧が届くまで前の一覧を見せる（読み込み中の表示でちらつかせない）
    placeholderData: keepPreviousData,
    retry: false,
    gcTime: 0,
  });
}
