// チャンネルに参加する。成功したら、一覧・サイドバー・詳細を取り直す（再読込なしで画面に反映する）。
// 取り直しが終わるまで送信中のままにして、二重に送らせない。
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  throwIfWriteStopped,
  useWriteStopSignal,
} from "../../../lib/write-stop";
import { channelFolderKeys } from "../../channel-folders/keys";
import { joinChannel } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";

export function useJoinChannel() {
  const queryClient = useQueryClient();
  const writeStop = useWriteStopSignal();
  return useMutation({
    mutationFn: async (channelId: string) => {
      throwIfWriteStopped(writeStop);
      return joinChannel(channelId);
    },
    onSuccess: () =>
      Promise.all(
        [channelKeys.all, channelFolderKeys.all].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}
