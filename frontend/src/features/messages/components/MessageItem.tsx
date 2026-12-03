// メッセージ1件の行。投稿者・日時・本文を出す。自分の投稿（canModify）には「編集」「削除」を付ける。
// 編集はその場で編集欄に切り替え、削除は確認のダイアログを出す。削除済みは本文の代わりに「このメッセージは削除されました」を出す（C-57）。
// onOpenThread があるときは、スレッドを開く「返信 n 件」（まだなければ「返信」）のボタンを付ける。返信（親がある投稿）には付けない（返信は1段だけ）。
// 削除済みの投稿は、返信が残っているときだけ付ける（既存の返信を見られる）。
// 本文のない投稿（添付だけ。API の body が空文字。#270）は、本文の段を出さない。
// 添付（#140）は本文の下に出す。削除済みには出さない。自分の投稿（canModify）の添付には、1件ずつの削除を付ける（#270）。
// 呼び出し側が renderAuthorProfileActions を渡したときだけ、有効な投稿者の名前からカードを開く（#243。チャンネルだけ）。カードは div を含むため、そのときは行の頭を p ではなく div で包む。
import { useState, type ReactNode, type RefObject } from "react";
import { Button } from "../../../components/Button";
import { RegisterToPersonalSpaceButton } from "../../personal-space";
import { ProfileCardTrigger } from "../../profile";
import type { RoomMessage } from "../api/message-api";
import { formatMessageTime } from "../format-time";
import { DeleteMessageDialog } from "./DeleteMessageDialog";
import { MessageAttachments } from "./MessageAttachments";
import { MessageBody } from "./MessageBody";
import { MessageEditForm } from "./MessageEditForm";
import { ReactionBar } from "./ReactionBar";

export type MessageFocus = {
  rowRef: RefObject<HTMLLIElement | null>;
  markedAttachmentId?: string;
  notice?: string;
};

type MessageItemProps = {
  message: RoomMessage;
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
  focus?: MessageFocus;
};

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
  if (message.deleted && !canOpenThread) return null;
  return (
    <div className="flex flex-wrap items-start gap-2">
      {canOpenThread && (
        <ThreadButton message={message} onOpenThread={onOpenThread} />
      )}
      {!message.deleted && (
        <RegisterToPersonalSpaceButton
          targetType="message"
          targetId={message.id}
          targetLabel={`${message.author.displayName}の${message.parentMessageId === null ? "投稿" : "返信"}`}
        />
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

/** 本文の段（削除済みの表示・編集欄・本文）。本文のない投稿（body が空文字。#270）は何も出さない */
function MessageContent({
  message,
  editing,
  onCloseEdit,
}: {
  message: RoomMessage;
  editing: boolean;
  onCloseEdit: () => void;
}) {
  if (message.deleted || message.body === null)
    return <p className="text-text-muted">このメッセージは削除されました</p>;
  if (editing)
    return (
      <MessageEditForm
        roomId={message.roomId}
        parentMessageId={message.parentMessageId}
        messageId={message.id}
        originalBody={message.body}
        originalMentions={message.mentions}
        hasAttachments={message.attachments.length > 0}
        onClose={onCloseEdit}
      />
    );
  if (message.body === "") return null;
  return <MessageBody body={message.body} mentions={message.mentions} />;
}

function MessageHeader({
  message,
  retired,
  renderAuthorProfileActions,
}: Pick<
  MessageItemProps,
  "message" | "retired" | "renderAuthorProfileActions"
>) {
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

export function MessageItem({
  message,
  retired,
  renderAuthorProfileActions,
  canModify,
  onOpenThread,
  canReact = false,
  pickerOpen,
  onPickerOpenChange,
  onDeleted,
  focus,
}: MessageItemProps) {
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const [localPickerOpen, setLocalPickerOpen] = useState(false);
  const { rowRef, markedAttachmentId, notice } = focus ?? {};
  const close = () => setMode("view");
  return (
    <li
      className="mb-3"
      ref={rowRef}
      tabIndex={rowRef === undefined ? undefined : -1}
    >
      <MessageHeader
        message={message}
        retired={retired}
        renderAuthorProfileActions={renderAuthorProfileActions}
      />
      <MessageContent
        message={message}
        editing={mode === "edit"}
        onCloseEdit={close}
      />
      {notice !== undefined && <p role="status">{notice}</p>}
      {!message.deleted && (
        <MessageAttachments
          attachments={message.attachments}
          markedAttachmentId={markedAttachmentId}
          owner={
            canModify
              ? {
                  roomId: message.roomId,
                  parentMessageId: message.parentMessageId,
                  messageId: message.id,
                }
              : undefined
          }
          lastOfBodyless={
            message.body === "" && message.attachments.length === 1
          }
        />
      )}
      {!message.deleted && (
        <ReactionBar
          message={message}
          canReact={canReact}
          pickerOpen={pickerOpen ?? localPickerOpen}
          onPickerOpenChange={onPickerOpenChange ?? setLocalPickerOpen}
        />
      )}
      <MessageActions
        message={message}
        canModify={canModify}
        editing={mode === "edit"}
        onOpenThread={onOpenThread}
        onEdit={() => setMode("edit")}
        onDelete={() => setMode("delete")}
      />
      {canModify && !message.deleted && mode === "delete" && (
        <DeleteMessageDialog
          roomId={message.roomId}
          parentMessageId={message.parentMessageId}
          messageId={message.id}
          onClose={close}
          onDeleted={onDeleted}
        />
      )}
    </li>
  );
}
