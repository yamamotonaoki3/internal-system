// メッセージを削除する（再認証が要る操作）。再認証（必要なら）を挟んで送る。再認証が完了しなかった場合は、要求を送らずに NotSentError にする。
// 成功したら、部屋の一覧（返信ならスレッド）の該当の1件を削除済みに替える（再読み込みなしで出る）。useReauth を使うため、削除の確認のダイアログの中だけで呼ぶ。
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useWriteStopSignal } from "../../../lib/write-stop";
import { useReauth } from "../../auth";
import { deleteMessage } from "../api/message-api";
import { NotSentError } from "../describe-error";
import { replaceCachedMessage } from "./replace-room-message";
import { refreshChangeRequestMarks } from "./refresh-change-request-marks";
import { useRoomChangeRequestContext } from "./useRoomChangeRequests";
import { confirmChangeRequestTargetDeleted } from "./change-request-detail-store";

export function useDeleteMessage(
  roomId: string,
  parentMessageId: string | null = null,
) {
  const queryClient = useQueryClient();
  const tracksDetails = useRoomChangeRequestContext()?.roomId === roomId;
  const { withReauth } = useReauth();
  // 読むだけに切り替わったら、再認証を待つ削除を取りやめる（送った後の結果は受ける）
  const writeStop = useWriteStopSignal();
  return useMutation({
    mutationFn: async (messageId: string) => {
      let sent = false;
      try {
        await withReauth(
          "メッセージの削除",
          async () => {
            sent = true;
            await deleteMessage(messageId);
            if (tracksDetails)
              confirmChangeRequestTargetDeleted(queryClient, roomId, messageId);
          },
          writeStop,
        );
      } catch (error) {
        if (sent) throw error;
        throw new NotSentError({ cause: error });
      }
      return messageId;
    },
    onSuccess: (messageId) => {
      void refreshChangeRequestMarks(queryClient, roomId);
      return replaceCachedMessage(
        queryClient,
        { roomId, parentMessageId },
        messageId,
        (message) => ({
          id: message.id,
          roomId: message.roomId,
          parentMessageId: message.parentMessageId,
          replyCount: message.replyCount,
          author: message.author,
          createdAt: message.createdAt,
          editedAt: null,
          deleted: true,
          body: null,
          mentions: [],
          reactions: [],
          attachments: [],
        }),
      );
    },
  });
}
