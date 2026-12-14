// 復元の完了の文に名前を出してよいかを、今の閲覧の資格で確かめる（S-38・C-240）。
// 復元したチャンネルはアーカイブの一覧から外れるため、一覧の行では資格を確かめられない。
import { skipToken, useQuery } from "@tanstack/react-query";
import { useSignedInUserId } from "../../auth";
import { fetchAdminChannel } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";

/** 今も見えると確かめられたときだけ名前を返す。確かめている間と、確かめられないときは undefined */
export function useConfirmedChannelName(
  channelId: string | undefined,
): string | undefined {
  const userId = useSignedInUserId();
  const confirmation = useQuery({
    queryKey: channelKeys.confirmation(userId ?? "", channelId ?? ""),
    queryFn:
      channelId === undefined
        ? skipToken
        : ({ signal }) => fetchAdminChannel(channelId, signal),
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  // 取り直している間（結果が出ていない間）と、取り直しに失敗したときは、前に読めた名前も使わない
  return confirmation.isSuccess && confirmation.fetchStatus === "idle"
    ? confirmation.data.name
    : undefined;
}
