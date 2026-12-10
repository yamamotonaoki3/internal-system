// メッセージの一覧（4つの状態：読み込み中・エラー・0件・あり）。1件ごとの表示は MessageItem、本文は MessageBody が出す。
// 一覧は role="log"・aria-live="polite"（新着を読み上げる。名前は label で替えられる）。
import {
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import type { RoomMessage } from "../api/message-api";
import { describeError } from "../describe-error";
import { useRoomChangeRequestContext } from "../hooks/useRoomChangeRequests";
import { isRetiredAuthor } from "../retired-author";
import { MessageItem } from "./MessageItem";

type MessageListProps = {
  messages: RoomMessage[] | undefined;
  isPending: boolean;
  error: unknown;
  onRetry?: () => void;
  keepOpenDetails?: boolean;
  emptyText?: string;
  /** 一覧の読み上げの名前（既定は「メッセージ一覧」） */
  label?: string;
  /** サーバーの isActive に加えて「退職者」を併記する投稿者の利用者ID（既定は追加なし） */
  retiredAuthorIds?: readonly string[];
  renderAuthorProfileActions?: (author: RoomMessage["author"]) => ReactNode;
  /** ログイン中の利用者のID。自分の投稿の判定に使う。なければ、どの投稿も自分のものとしない */
  currentUserId?: string;
  /** 自分の投稿に「編集」「削除」を出すか（部屋が許すとき。既定は出さない） */
  canModifyOwn?: boolean;
  /** スレッドを開く。あれば、各メッセージにスレッドのボタンを出す */
  onOpenThread?: (parentMessageId: string) => void;
  /** リアクションを付け外しできるか（部屋が許すとき。投稿者は問わない。既定は出さない） */
  canReact?: boolean;
  /** リアクションのピッカーを開いている投稿の ID。別の一覧（スレッドの親など）と合わせて同時に1つにするとき、呼び出し側が持つ */
  pickerOpenId?: string | null;
  onPickerOpenIdChange?: (messageId: string | null) => void;
  /** 削除が成功したあとに呼ぶ（画面ごとの取り直しのため。省略できる） */
  onDeleted?: () => void;
  targetMessageId?: string;
  targetRef?: Ref<HTMLLIElement>;
};

export function MessageList({
  messages,
  isPending,
  error,
  onRetry,
  keepOpenDetails = false,
  label = "メッセージ一覧",
  ...rows
}: MessageListProps) {
  const openIds = useOpenRoomDetails(keepOpenDetails);
  if (isPending && error == null) return <p role="status">読み込み中です</p>;
  return (
    <>
      {error != null && (
        <Alert tone="error" role="alert">
          <p>
            {label}を読み込めませんでした。<span>{describeError(error)}</span>
          </p>
          {onRetry !== undefined && (
            <Button variant="secondary" onClick={onRetry}>
              もう一度読み込む
            </Button>
          )}
        </Alert>
      )}
      {(messages !== undefined || openIds.length > 0) && (
        <MessageRows
          {...rows}
          messages={messages}
          openIds={openIds}
          label={label}
        />
      )}
    </>
  );
}

const ignoreSubscription = () => () => undefined;
const emptySnapshot = () => 0;

function useOpenRoomDetails(enabled: boolean): string[] {
  const room = useRoomChangeRequestContext();
  const store = enabled ? room?.store : undefined;
  useSyncExternalStore(
    store?.subscribe ?? ignoreSubscription,
    store?.getSnapshot ?? emptySnapshot,
  );
  return store?.openMessageIds("room") ?? [];
}

type MessageRowOptions = Omit<
  MessageListProps,
  | "messages"
  | "isPending"
  | "error"
  | "onRetry"
  | "keepOpenDetails"
  | "label"
  | "emptyText"
>;

type Row = { id: string; message?: RoomMessage };

function MessageRows({
  messages,
  openIds,
  label,
  emptyText = "まだメッセージはありません",
  ...options
}: MessageRowOptions & {
  messages: RoomMessage[] | undefined;
  openIds: readonly string[];
  label: string;
  emptyText?: string;
}) {
  const log =
    messages === undefined
      ? undefined
      : { role: "log", "aria-live": "polite" as const, "aria-label": label };
  const rows =
    messages?.map((message) => ({ id: message.id, message })) ??
    openIds.map((id) => ({ id }));
  return (
    <div {...log} className="mb-4 max-h-96 overflow-y-auto">
      {messages?.length === 0 ? (
        <p className="text-text-muted">{emptyText}</p>
      ) : (
        <MessageItems {...options} rows={rows} />
      )}
    </div>
  );
}

function MessageItems({
  rows,
  retiredAuthorIds = [],
  renderAuthorProfileActions,
  currentUserId,
  canModifyOwn,
  onOpenThread,
  canReact,
  pickerOpenId: controlledOpenId,
  onPickerOpenIdChange,
  onDeleted,
  targetMessageId,
  targetRef,
}: MessageRowOptions & { rows: readonly Row[] }) {
  const [localOpenId, setLocalOpenId] = useState<string | null>(null);
  const pickerOpenId =
    controlledOpenId === undefined ? localOpenId : controlledOpenId;
  const setPickerOpenId = onPickerOpenIdChange ?? setLocalOpenId;
  return (
    <ul>
      {rows.map(({ id, message }) =>
        message === undefined ? (
          <MessageItem
            key={id}
            detailMessageId={id}
            retired={false}
            canModify={false}
          />
        ) : (
          <MessageItem
            key={id}
            message={message}
            target={id === targetMessageId}
            targetRef={id === targetMessageId ? targetRef : undefined}
            retired={isRetiredAuthor(message.author, retiredAuthorIds)}
            renderAuthorProfileActions={renderAuthorProfileActions}
            canModify={
              canModifyOwn === true && message.author.id === currentUserId
            }
            onOpenThread={onOpenThread}
            canReact={canReact}
            pickerOpen={pickerOpenId === id}
            onPickerOpenChange={(open) => setPickerOpenId(open ? id : null)}
            onDeleted={onDeleted}
          />
        ),
      )}
    </ul>
  );
}
