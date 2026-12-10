// 部屋のメッセージ（一覧と入力欄）。チャンネルの詳細（S-05）から使う。DM・スレッドも同じ部品を使えるよう、channels の外に置く。
// 入力欄は、参加していて（joined）投稿できる（canPost）ときだけ出す。
// 文言・退職者の併記・投稿の通知は任意の props で差し替える（既定はチャンネルの動き。DM は features/dms から渡す）。
import { useEffect, type ReactNode } from "react";
import { Alert } from "../../../components/Alert";
import { useDisplayReadError } from "../../../lib/query-write-guard";
import { isTransientReadFailure } from "../../../lib/read-failure";
import { useSignedInUserId } from "../../auth";
import type { RoomMessage } from "../api/message-api";
import { messageKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";
import { useRoomMessages } from "../hooks/useRoomMessages";
import type { AttachmentPublicationConfig } from "./AttachmentList";
import { MessageComposer } from "./MessageComposer";
import { MessageList, useOpenMessageDetailIds } from "./MessageList";

type RoomMessagesProps = {
  roomId: string;
  canPost: boolean;
  joined: boolean;
  /** 一覧の取得が 404 のときの文 */
  notFoundText?: string;
  /** 0件のときの文 */
  emptyText?: string;
  /** 参加中で投稿できないときの案内 */
  cannotPostText?: string;
  /** 表示名に「退職者」を併記する投稿者の利用者ID */
  retiredAuthorIds?: readonly string[];
  renderAuthorProfileActions?: (author: RoomMessage["author"]) => ReactNode;
  /** 自分の投稿に「編集」「削除」を出すか。投稿の権限（canPost）とは別（既定は出さない） */
  canModifyOwn?: boolean;
  /** 投稿が成功したあとに呼ぶ */
  onPosted?: () => void;
  /** 削除が成功したあとに呼ぶ（画面ごとの取り直しのため。省略できる） */
  onDeleted?: () => void;
  /** 投稿が失敗したときに、エラーのまま呼ぶ */
  onPostError?: (error: unknown) => void;
  /** 表示している最新のメッセージの ID が変わったときに呼ぶ（既読のため）。0件・取得失敗では呼ばない */
  onLatestMessageIdChange?: (messageId: string) => void;
  /** スレッドを開く。あれば、各メッセージに「返信 n 件」のボタンを出す */
  onOpenThread?: (parentMessageId: string) => void;
  /** 入力欄で、添付ごとに公開範囲を選ばせる設定（案件の部屋だけが渡す） */
  publication?: AttachmentPublicationConfig;
  keepLoadedOnFailure?: boolean;
};

function useRoomRead(
  roomId: string,
  keepLoadedOnFailure: boolean,
  onLatestMessageIdChange: RoomMessagesProps["onLatestMessageIdChange"],
) {
  const messages = useRoomMessages(roomId, { keepLoadedOnFailure });
  const error = useDisplayReadError(messageKeys.room(roomId), messages.error);
  const transient = isTransientReadFailure(error);
  const hideMessages = transient && !keepLoadedOnFailure;
  const visibleMessages = hideMessages ? undefined : messages.data;
  const latestId = visibleMessages?.at(-1)?.id;
  // 表示している最新の ID を、外部（既読の送信）へ知らせる同期
  useEffect(() => {
    if (latestId !== undefined) onLatestMessageIdChange?.(latestId);
  }, [latestId, onLatestMessageIdChange]);
  return { messages, error, transient, hideMessages, visibleMessages };
}

export function RoomMessages({
  roomId,
  canPost,
  joined,
  notFoundText = "このチャンネルは表示できません",
  emptyText,
  cannotPostText = "このチャンネルに投稿できるのは、部署のオーナーと全体管理者だけです",
  retiredAuthorIds,
  renderAuthorProfileActions,
  canModifyOwn = false,
  onPosted,
  onDeleted,
  onPostError,
  onLatestMessageIdChange,
  onOpenThread,
  publication,
  keepLoadedOnFailure = false,
}: RoomMessagesProps) {
  const userId = useSignedInUserId();
  const { messages, error, transient, hideMessages, visibleMessages } =
    useRoomRead(roomId, keepLoadedOnFailure, onLatestMessageIdChange);
  const hiddenDetailIds = useOpenMessageDetailIds(hideMessages);
  // 見えなくなった（非公開にされた・アーカイブされた等）。一覧も入力欄も出さない
  if (isApiError(messages.error) && messages.error.status === 404)
    return <p>{notFoundText}</p>;
  return (
    <div className="mb-6">
      <MessageList
        key={roomId}
        messages={visibleMessages}
        isPending={messages.isPending}
        error={error}
        onRetry={
          transient
            ? () => void messages.refetch({ cancelRefetch: false })
            : undefined
        }
        hiddenDetailIds={hiddenDetailIds}
        preserveEdits={hideMessages && canModifyOwn}
        emptyText={emptyText}
        retiredAuthorIds={retiredAuthorIds}
        renderAuthorProfileActions={renderAuthorProfileActions}
        currentUserId={userId}
        canModifyOwn={canModifyOwn}
        canReact={canModifyOwn}
        onOpenThread={onOpenThread}
        onDeleted={onDeleted}
      />
      {joined &&
        (canPost ? (
          // 部屋や利用者が替わったら作り直す（入力と下書きを持ち越さない）
          <MessageComposer
            key={`${userId ?? "anonymous"}:${roomId}`}
            roomId={roomId}
            userId={userId}
            onPosted={onPosted}
            onPostError={onPostError}
            publication={publication}
          />
        ) : (
          <Alert tone="info">{cannotPostText}</Alert>
        ))}
    </div>
  );
}
