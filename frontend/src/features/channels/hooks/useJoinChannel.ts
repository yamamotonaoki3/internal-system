// チャンネルに参加する。成功したら、一覧・サイドバー・詳細を取り直す（再読込なしで画面に反映する）。
// 取り直しが終わるまで送信中のままにして、二重に送らせない。
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSignedInUserId } from "../../auth";
import {
  throwIfWriteStopped,
  useWriteStopSignal,
} from "../../../lib/write-stop";
import { channelFolderKeys } from "../../channel-folders/keys";
import { joinChannel } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";
import { cancelFirstOtherAnnouncements } from "./cancel-first-other-announcements";

export function useJoinChannel() {
  const queryClient = useQueryClient();
  const writeStop = useWriteStopSignal();
  const userId = useSignedInUserId();
  return useMutation({
    mutationFn: async (channelId: string) => {
      throwIfWriteStopped(writeStop);
      return joinChannel(channelId);
    },
    onSuccess: async () => {
      await cancelFirstOtherAnnouncements(queryClient, userId);
      await Promise.all(
        [channelKeys.all, channelFolderKeys.all].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
}
