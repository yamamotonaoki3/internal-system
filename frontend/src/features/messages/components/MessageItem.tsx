// メッセージ1件の行。投稿者・日時・本文を出す。自分の投稿（canModify）には「編集」「削除」を付ける。
// 編集はその場で編集欄に切り替え、削除は確認のダイアログを出す。削除済みは本文の代わりに「このメッセージは削除されました」を出す（C-57）。
// onOpenThread があるときは、スレッドを開く「返信 n 件」（まだなければ「返信」）のボタンを付ける。返信（親がある投稿）には付けない（返信は1段だけ）。
// 削除済みの投稿は、返信が残っているときだけ付ける（既存の返信を見られる）。
// 本文のない投稿（添付だけ。API の body が空文字。#270）は、本文の段を出さない。
// 添付（#140）は本文の下に出す。削除済みには出さない。自分の投稿（canModify）の添付には、1件ずつの削除を付ける（#270）。
// 呼び出し側が renderAuthorProfileActions を渡したときだけ、有効な投稿者の名前からカードを開く（#243。チャンネルだけ）。カードは div を含むため、そのときは行の頭を p ではなく div で包む。
// renderAction は、行の末尾に呼び出し側の操作を足す（#561。スレッドの返信の「案件全体に共有」）。削除済みの行でも呼ぶ（開いている確認画面を、呼び出し側が止められるように）。
import { useState, type ReactNode, type Ref } from "react";
import { Button } from "../../../components/Button";
import { ProfileCardTrigger } from "../../profile";
import type { RoomMessage } from "../api/message-api";
import { formatMessageTime } from "../format-time";
import { useAnnouncementModeration } from "../hooks/useAnnouncementModeration";
import type { AnnouncementActionTarget } from "../hooks/useAnnouncementModeration";
import { AnnouncementActions } from "./AnnouncementActions";
import { DeleteMessageDialog } from "./DeleteMessageDialog";
import { MessageAttachments } from "./MessageAttachments";
import { MessageBody } from "./MessageBody";
import { MessageEditForm } from "./MessageEditForm";
import { PendingMarks } from "./PendingMarks";
import { ReactionBar } from "./ReactionBar";

type MessageItemProps = {
  /** 「（退職者）」を併記するか */
  retired: boolean;
  /** あれば、退職者でない投稿者の名前をプロフィールカード（S-27）を開くボタンにし、戻り値をカードに足す。なければ文字だけ（DM・案件の部屋・スレッドは今のまま） */
  renderAuthorProfileActions?: (author: RoomMessage["author"]) => ReactNode;
  /** 自分の投稿を編集・削除できる状態か（投稿者が自分で、部屋が許すとき）。削除済みには出さない */
  canModify: boolean;
  /** スレッドを開く（親のメッセージの ID を渡す）。なければスレッドのボタンを出さない */
  onOpenThread?: (parentMessageId: string) => void;
  /** リアクションを付け外しできる状態か（部屋が許すとき。投稿者は問わない）。偽なら、付いているチップは読み取り専用で出す */
  canReact?: boolean;
  /** リアクションのピッカーが開いているか。開くのは同時に1つだけにするため、呼び出し側が持つ。なければこの行だけで持つ */
  pickerOpen?: boolean;
  onPickerOpenChange?: (open: boolean) => void;
  /** 削除が成功したあとに呼ぶ（画面ごとの取り直しのため。省略できる） */
  onDeleted?: () => void;
  onEditDirtyChange?: (session: symbol, dirty: boolean) => void;
  editorUserId?: string;
  /** 一時的な取得失敗で本文を出せない間も、すでに開いた編集欄を保つ */
  preserveEdit?: boolean;
  /** 一覧の取得は成功したが、編集中の投稿が含まれないときに案内する */
  showMissingSourceNotice?: boolean;
  target?: boolean;
  targetRef?: Ref<HTMLLIElement>;
  /** 行の末尾に足す、呼び出し側の操作（#561）。出すかどうかは呼び出し側が決める */
  renderAction?: (message: RoomMessage) => ReactNode;
} & (
  | { message: RoomMessage; detailMessageId?: never }
  | { message?: undefined; detailMessageId: string }
);

function MessageAuthor({
  author,
  retired,
  renderAuthorProfileActions,
}: Pick<MessageItemProps, "retired" | "renderAuthorProfileActions"> & {
  author: RoomMessage["author"];
}) {
  const linkAuthor = !retired && renderAuthorProfileActions !== undefined;
  return linkAuthor ? (
    <ProfileCardTrigger
      userId={author.id}
      displayName={author.displayName}
      actions={renderAuthorProfileActions(author)}
    />
  ) : (
    <span className="font-bold">{author.displayName}</span>
  );
}

function ThreadButton({
  message,
  onOpenThread,
}: {
  message: RoomMessage;
  onOpenThread: (parentMessageId: string) => void;
}) {
  const author = message.author.displayName;
  if (message.replyCount === 0)
    return (
      <Button
        variant="ghost"
        aria-label={`${author}の投稿に返信する`}
        onClick={() => onOpenThread(message.id)}
      >
        返信
      </Button>
    );
  return (
    <Button
      variant="ghost"
      aria-label={`返信 ${message.replyCount} 件（${author}の投稿）`}
      onClick={() => onOpenThread(message.id)}
    >
      返信 {message.replyCount} 件
    </Button>
  );
}

function MessageActions({
  message,
  canModify,
  editing,
  onOpenThread,
  onEdit,
  onDelete,
}: {
  message: RoomMessage;
  canModify: boolean;
  editing: boolean;
  onOpenThread?: (parentMessageId: string) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const canOpenThread =
    onOpenThread !== undefined &&
    message.parentMessageId === null &&
    (!message.deleted || message.replyCount > 0);
  const canEditOrDelete = canModify && !message.deleted && !editing;
  if (!canOpenThread && !canEditOrDelete) return null;
  return (
    <div className="flex gap-2">
      {canOpenThread && (
        <ThreadButton message={message} onOpenThread={onOpenThread} />
      )}
      {canEditOrDelete && (
        <>
          <Button variant="ghost" onClick={onEdit}>
            編集
          </Button>
          <Button variant="ghost" onClick={onDelete}>
            削除
          </Button>
        </>
      )}
    </div>
  );
}

/** 本文のない投稿（body が空文字。#270）は、本文の段を出さない */
function MessageContent({ message }: { message: RoomMessage }) {
  if (message.deleted || message.body === null)
    return <p className="text-text-muted">このメッセージは削除されました</p>;
  if (message.body === "") return null;
  return <MessageBody body={message.body} mentions={message.mentions} />;
}

function MessageHeader({
  message,
  retired,
  renderAuthorProfileActions,
}: Pick<MessageItemProps, "retired" | "renderAuthorProfileActions"> & {
  message: RoomMessage;
}) {
  const Header: "p" | "div" =
    renderAuthorProfileActions === undefined ? "p" : "div";
  return (
    <Header className="text-sm">
      <MessageAuthor
        author={message.author}
        retired={retired}
        renderAuthorProfileActions={renderAuthorProfileActions}
      />
      {retired && <span className="text-text-muted">（退職者）</span>}{" "}
      <time dateTime={message.createdAt} className="text-text-muted">
        {formatMessageTime(message.createdAt)}
      </time>
      {message.editedAt !== null && (
        <span className="text-text-muted">（編集済み）</span>
      )}
    </Header>
  );
}

function ModerationActions({
  message,
  target,
}: {
  message: RoomMessage;
  target: AnnouncementActionTarget;
}) {
  const moderation = useAnnouncementModeration();
  if (
    moderation?.role == null ||
    message.deleted ||
    moderation.selfId === message.author.id
  )
    return null;
  return <AnnouncementActions moderation={moderation} target={target} />;
}

type EditorProps = Pick<
  MessageItemProps,
  | "message"
  | "canModify"
  | "editorUserId"
  | "onEditDirtyChange"
  | "preserveEdit"
  | "showMissingSourceNotice"
>;

function useMessageEditor({
  message,
  canModify,
  editorUserId,
  onEditDirtyChange,
  preserveEdit = false,
  showMissingSourceNotice,
}: EditorProps) {
  const [target, setTarget] = useState<
    | (Pick<RoomMessage, "roomId" | "parentMessageId" | "id"> & {
        userId: string | undefined;
        session: symbol;
      })
    | null
  >(null);
  const canEdit =
    message === undefined
      ? preserveEdit
      : canModify && !message.deleted && message.body !== null;
  const editing = canEdit && target !== null && target.userId === editorUserId;
  if (!editing && target !== null) setTarget(null);
  const editor = editing ? (
    <MessageEditForm
      roomId={target.roomId}
      parentMessageId={target.parentMessageId}
      messageId={target.id}
      originalBody={message?.body ?? undefined}
      originalMentions={message?.mentions}
      hasAttachments={(message?.attachments.length ?? 0) > 0}
      showMissingSourceNotice={showMissingSourceNotice}
      onDirtyChange={(dirty) => onEditDirtyChange?.(target.session, dirty)}
      onClose={() => {
        setTarget((current) => (current === target ? null : current));
        onEditDirtyChange?.(target.session, false);
      }}
    />
  ) : null;
  return {
    editor,
    open: (message: RoomMessage) => {
      setTarget({
        roomId: message.roomId,
        parentMessageId: message.parentMessageId,
        id: message.id,
        userId: editorUserId,
        session: Symbol(),
      });
    },
  };
}

function MessageItemActions({
  message,
  canModify,
  editing,
  target,
  onOpenThread,
  onEdit,
  onDeleted,
  renderAction,
}: Pick<
  MessageItemProps,
  "canModify" | "onOpenThread" | "onDeleted" | "renderAction"
> & {
  message: RoomMessage;
  target: AnnouncementActionTarget;
  editing: boolean;
  onEdit: () => void;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  return (
    <>
      <MessageActions
        message={message}
        canModify={canModify}
        editing={editing}
        onOpenThread={onOpenThread}
        onEdit={onEdit}
        onDelete={() => setDeleteOpen(true)}
      />
      <ModerationActions message={message} target={target} />
      {canModify && !message.deleted && deleteOpen && (
        <DeleteMessageDialog
          roomId={message.roomId}
          parentMessageId={message.parentMessageId}
          messageId={message.id}
          onClose={() => setDeleteOpen(false)}
          onDeleted={onDeleted}
        />
      )}
      {renderAction?.(message)}
    </>
  );
}

export function MessageItem({
  message,
  detailMessageId,
  retired,
  renderAuthorProfileActions,
  canModify,
  onOpenThread,
  canReact = false,
  pickerOpen,
  onPickerOpenChange,
  onDeleted,
  editorUserId,
  onEditDirtyChange,
  preserveEdit,
  showMissingSourceNotice,
  target,
  targetRef,
  renderAction,
}: MessageItemProps) {
  const [localPickerOpen, setLocalPickerOpen] = useState(false);
  const { editor, open } = useMessageEditor({
    message,
    canModify,
    editorUserId,
    onEditDirtyChange,
    preserveEdit,
    showMissingSourceNotice,
  });
  const targetOfAction =
    message === undefined
      ? undefined
      : {
          messageId: message.id,
          roomId: message.roomId,
          parentMessageId: message.parentMessageId,
          authorName: message.author.displayName,
        };
  const highlight = target ? { "aria-current": true, tabIndex: -1 } : undefined;
  return (
    <li
      ref={targetRef}
      className={target ? "mb-3 rounded-md bg-info-bg" : "mb-3"}
      {...highlight}
    >
      {message !== undefined && (
        <MessageHeader
          message={message}
          retired={retired}
          renderAuthorProfileActions={renderAuthorProfileActions}
        />
      )}
      {editor}
      {message !== undefined && (
        <>
          {editor === null && <MessageContent message={message} />}
          {!message.deleted && (
            <MessageExtras
              message={message}
              canModify={canModify}
              canReact={canReact}
              pickerOpen={pickerOpen ?? localPickerOpen}
              onPickerOpenChange={onPickerOpenChange ?? setLocalPickerOpen}
            />
          )}
        </>
      )}
      <PendingMarks
        message={
          message === undefined
            ? { id: detailMessageId, deleted: false }
            : message
        }
        target={targetOfAction}
        onlyOpen={message === undefined}
      />
      {message !== undefined && targetOfAction !== undefined && (
        <MessageItemActions
          message={message}
          canModify={canModify}
          editing={editor !== null}
          target={targetOfAction}
          onOpenThread={onOpenThread}
          onEdit={() => open(message)}
          onDeleted={onDeleted}
          renderAction={renderAction}
        />
      )}
    </li>
  );
}

function MessageExtras({
  message,
  canModify,
  canReact,
  pickerOpen,
  onPickerOpenChange,
}: {
  message: RoomMessage;
  canModify: boolean;
  canReact: boolean;
  pickerOpen: boolean;
  onPickerOpenChange: (open: boolean) => void;
}) {
  return (
    <>
      <MessageAttachments
        attachments={message.attachments}
        owner={
          canModify
            ? {
                messageId: message.id,
                roomId: message.roomId,
                parentMessageId: message.parentMessageId,
              }
            : undefined
        }
        lastOfBodyless={message.body === "" && message.attachments.length === 1}
      />
      <ReactionBar
        message={message}
        canReact={canReact}
        pickerOpen={pickerOpen}
        onPickerOpenChange={onPickerOpenChange}
      />
    </>
  );
}
