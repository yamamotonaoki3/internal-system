// メッセージを編集する。成功したら、応答の本文と編集日時を、部屋の一覧（返信ならスレッド）の該当の1件に反映する（再読み込みなしで出る）。
import type { Mention } from "../../../../../shared/message-rules";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  throwIfWriteStopped,
  useWriteStopSignal,
} from "../../../lib/write-stop";
import { editMessage } from "../api/message-api";
import { replaceCachedMessage } from "./replace-room-message";
import { refreshChangeRequestMarks } from "./refresh-change-request-marks";

export function useEditMessage(
  roomId: string,
  parentMessageId: string | null = null,
) {
  const queryClient = useQueryClient();
  const writeStop = useWriteStopSignal();
  return useMutation({
    mutationFn: async (input: {
      messageId: string;
      body: string;
      mentions: readonly Mention[];
    }) => {
      // 通信の復帰を待つ間に読むだけに切り替わったら、送らない
      throwIfWriteStopped(writeStop);
      return editMessage(input.messageId, input.body, input.mentions);
    },
    onSuccess: (edited) => {
      void refreshChangeRequestMarks(queryClient, roomId);
      return replaceCachedMessage(
        queryClient,
        { roomId, parentMessageId },
        edited.id,
        (message) =>
          message.deleted
            ? message
            : {
                ...message,
                body: edited.body,
                editedAt: edited.editedAt,
                mentions: edited.mentions,
              },
      );
    },
  });
}
