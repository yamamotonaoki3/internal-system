// メッセージの一覧（4つの状態：読み込み中・エラー・0件・あり）。1件ごとの表示は MessageItem、本文は MessageBody が出す。
// 一覧は role="log"・aria-live="polite"（新着を読み上げる。名前は label で替えられる）。
import {
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import type { RoomMessage } from "../api/message-api";
import { describeError, isApiError } from "../describe-error";
import {
  ChangeRequestSurfaceContext,
  useRoomChangeRequestContext,
} from "../hooks/useRoomChangeRequests";
import { isRetiredAuthor } from "../retired-author";
import { MessageItem } from "./MessageItem";

type MessageListProps = {
  messages: RoomMessage[] | undefined;
  isPending: boolean;
  error: unknown;
  onRetry?: () => void;
  hiddenDetailIds?: readonly string[];
  preserveEdits?: boolean;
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
  /** 各行の末尾に足す、呼び出し側の操作（#561） */
  renderAction?: (message: RoomMessage) => ReactNode;
};

export function MessageList({
  messages,
  isPending,
  error,
  onRetry,
  hiddenDetailIds = [],
  preserveEdits = false,
  label = "メッセージ一覧",
  ...rows
}: MessageListProps) {
  if (isPending && error == null) return <p role="status">読み込み中です</p>;
  const editDenied =
    isApiError(error) && [401, 403, 404].includes(error.status);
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
      {(messages !== undefined ||
        hiddenDetailIds.length > 0 ||
        preserveEdits) && (
        <MessageRows
          {...rows}
          canModifyOwn={rows.canModifyOwn === true && !editDenied}
          messages={messages}
          openIds={editDenied ? [] : hiddenDetailIds}
          preserveEdits={preserveEdits && !editDenied}
          label={label}
        />
      )}
    </>
  );
}

const ignoreSubscription = () => () => undefined;
const emptySnapshot = () => 0;

export function useOpenMessageDetailIds(): string[] {
  const room = useRoomChangeRequestContext();
  const surface = useContext(ChangeRequestSurfaceContext);
  const store = room?.store;
  useSyncExternalStore(
    store?.subscribe ?? ignoreSubscription,
    store?.getSnapshot ?? emptySnapshot,
  );
  return store?.openMessageIds(surface) ?? [];
}

type MessageRowOptions = Omit<
  MessageListProps,
  | "messages"
  | "isPending"
  | "error"
  | "onRetry"
  | "hiddenDetailIds"
  | "preserveEdits"
  | "label"
  | "emptyText"
>;

type Row = { id: string; message?: RoomMessage; preserveEdit?: boolean };
type DirtyEdits = ReadonlyMap<string, symbol>;

function canEdit(message: RoomMessage, options: MessageRowOptions): boolean {
  return (
    options.canModifyOwn === true && message.author.id === options.currentUserId
  );
}

function keepEdit(
  message: RoomMessage | undefined,
  preserveEdits: boolean,
  options: MessageRowOptions,
): boolean {
  if (message === undefined) return preserveEdits;
  return !message.deleted && message.body !== null && canEdit(message, options);
}

function MessageRows({
  messages,
  openIds,
  preserveEdits,
  label,
  emptyText = "まだメッセージはありません",
  ...options
}: MessageRowOptions & {
  messages: RoomMessage[] | undefined;
  openIds: readonly string[];
  preserveEdits: boolean;
  label: string;
  emptyText?: string;
}) {
  const userId = options.currentUserId;
  const [edits, setEdits] = useState<{
    userId: string | undefined;
    sessions: DirtyEdits;
  }>({ userId, sessions: new Map() });
  const visible = new Map(messages?.map((message) => [message.id, message]));
  const remainingEdits = new Map(
    edits.userId === userId
      ? [...edits.sessions].filter(([id]) =>
          keepEdit(visible.get(id), preserveEdits, options),
        )
      : [],
  );
  // 行の寿命は保ち、編集の記録だけを利用者の境目で捨てる。
  if (edits.userId !== userId || remainingEdits.size !== edits.sessions.size)
    setEdits({ userId, sessions: remainingEdits });

  // 最新のページに含まれない行にも、開いている詳細と書きかけの編集の置き場を保つ。
  const hiddenIds = new Set([...openIds, ...remainingEdits.keys()]);
  const rows: Row[] = [];
  for (const id of hiddenIds) {
    if (!visible.has(id))
      rows.push({ id, preserveEdit: remainingEdits.has(id) });
  }
  for (const [id, message] of visible) rows.push({ id, message });
  if (messages === undefined && rows.length === 0) return null;
  const log =
    messages === undefined
      ? undefined
      : { role: "log", "aria-live": "polite" as const, "aria-label": label };
  return (
    <div {...log} className="mb-4 max-h-96 overflow-y-auto">
      {rows.length === 0 ? (
        <p className="text-text-muted">{emptyText}</p>
      ) : (
        <MessageItems
          {...options}
          rows={rows}
          hasLoadedMessages={messages !== undefined}
          onEditDirtyChange={(id, session, dirty) =>
            setEdits((current) => {
              if (current.userId !== userId) return current;
              const sameEdit = current.sessions.get(id) === session;
              // 閉じた編集の保存が後から完了しても、新しい編集の記録を消さない。
              if (dirty ? sameEdit : !sameEdit) return current;
              const sessions = new Map(current.sessions);
              if (dirty) sessions.set(id, session);
              else sessions.delete(id);
              return { userId, sessions };
            })
          }
        />
      )}
    </div>
  );
}

function MessageItems({
  rows,
  hasLoadedMessages,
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
  renderAction,
  onEditDirtyChange,
}: MessageRowOptions & {
  rows: readonly Row[];
  hasLoadedMessages: boolean;
  onEditDirtyChange: (id: string, session: symbol, dirty: boolean) => void;
}) {
  const [localOpenId, setLocalOpenId] = useState<string | null>(null);
  const pickerOpenId =
    controlledOpenId === undefined ? localOpenId : controlledOpenId;
  const setPickerOpenId = onPickerOpenIdChange ?? setLocalOpenId;
  return (
    <ul>
      {rows.map(({ id, message, preserveEdit }) =>
        message === undefined ? (
          <MessageItem
            key={id}
            detailMessageId={id}
            retired={false}
            canModify={false}
            editorUserId={currentUserId}
            preserveEdit={preserveEdit}
            showMissingSourceNotice={hasLoadedMessages}
            onEditDirtyChange={(session, dirty) =>
              onEditDirtyChange(id, session, dirty)
            }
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
            editorUserId={currentUserId}
            onOpenThread={onOpenThread}
            canReact={canReact}
            pickerOpen={pickerOpenId === id}
            onPickerOpenChange={(open) => setPickerOpenId(open ? id : null)}
            onDeleted={onDeleted}
            renderAction={renderAction}
            onEditDirtyChange={(session, dirty) =>
              onEditDirtyChange(id, session, dirty)
            }
          />
        ),
      )}
    </ul>
  );
}
