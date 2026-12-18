// サイドバー用：参加中のチャンネル（GET /api/channels?joined=true）。
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { ChannelListFilter } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";
import { useChannels } from "./useChannels";

const JOINED: ChannelListFilter = { joined: true };

/**
 * departmentId は確認済みの本人の所属。異動では、サーバーが前の部署の専用・お知らせから外し、新しい部署のものに参加させるため、
 * 開いたまま所属が替わったら取り直す（前の部署の行を「参加中」に残さない）。利用者の切り替えは installUserSwitchGuard が扱う
 */
export function useJoinedChannels(departmentId?: string) {
  const queryClient = useQueryClient();
  const previous = useRef(departmentId);
  useEffect(() => {
    const before = previous.current;
    previous.current = departmentId;
    if (
      before === undefined ||
      departmentId === undefined ||
      before === departmentId
    )
      return;
    // 最初の取得の途中に無効にするだけだと、その取得に相乗りし、前の所属の結果が残る。取り消してから取り直す
    const queryKey = channelKeys.list(JOINED);
    void queryClient
      .cancelQueries({ queryKey })
      .then(() => queryClient.invalidateQueries({ queryKey }));
  }, [departmentId, queryClient]);
  return useChannels(JOINED);
}
