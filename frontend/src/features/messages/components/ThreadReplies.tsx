// スレッドの中身（S-07）：親の投稿・返信の一覧・返信の入力欄。枠（見出し・閉じる・既読）は features/threads の ThreadPane が持つ。
// 4つの状態：読み込み中・取得に失敗（404 は「スレッドが見つかりません」）・0件・あり。取得に失敗しても、取得済みの返信は残して上にエラーを出す。
// 返信できない理由（replyBlockedReason）があるときは、入力欄の代わりに案内を出す。表示の制御だけで、認可は投稿のときにサーバーが行う。
// 親は表示だけ（編集・削除は出さない）。自分の返信の編集・削除は、参加していて（joined）部屋に書き込めるとき（roomWritable）だけ出す。返信できない理由（replyBlockedReason）には頼らない（優先順で部屋の理由が隠れるため）。
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import {
  REPLY_BLOCKED_REASONS,
  type ReplyBlockedReason,
} from "../../../../../shared/message-rules";
import { useSignedInUserId } from "../../auth";
import { describeError, isApiError } from "../describe-error";
import {
  useThreadReplies,
  type ThreadRepliesData,
} from "../hooks/useThreadReplies";
import type { RoomMessage } from "../api/message-api";
import { useLoadOlderReplies } from "../hooks/useLoadOlderReplies";
import { useTargetReply } from "../hooks/useTargetReply";
import {
  ChangeRequestSurfaceContext,
  useRoomChangeRequestContext,
} from "../hooks/useRoomChangeRequests";
import { isRetiredAuthor } from "../retired-author";
import type { AttachmentPublicationConfig } from "./AttachmentList";
import { MessageComposer } from "./MessageComposer";
import { MessageItem } from "./MessageItem";
import { MessageList } from "./MessageList";

const BLOCKED_TEXT = {
  [REPLY_BLOCKED_REASONS.deletedParent]:
    "元のメッセージが削除されたため、返信できません",
  [REPLY_BLOCKED_REASONS.notJoined]: "このチャンネルに参加すると、返信できます",
  [REPLY_BLOCKED_REASONS.caseClosed]: "終了した案件のため、返信できません",
  [REPLY_BLOCKED_REASONS.readOnly]:
    "このチャンネルは読み取り専用のため、返信できません",
  [REPLY_BLOCKED_REASONS.partnerInactive]:
    "相手のアカウントが無効になっているため、返信できません",
} as const satisfies Record<ReplyBlockedReason, string>;

type ThreadRepliesProps = {
  parentMessageId: string;
  targetReplyId?: string;
  onTargetSettled?: (element: HTMLLIElement) => void;
  /** 今開いている部屋。親がこの部屋のものでなければ、見つからないスレッドとして扱う（別の部屋のスレッドを、この部屋のものとして開かない） */
  roomId?: string;
  /** 表示名に「退職者」を併記する投稿者の利用者ID */
  retiredAuthorIds?: readonly string[];
  /** 表示している最新の返信の ID が変わったときに呼ぶ（既読のため）。0件・取得失敗・参加していないとき・見つからないときは呼ばない */
  onLatestReplyIdChange?: (replyId: string) => void;
  /** 返信の投稿が成功したあとに呼ぶ（使う側の一覧の取り直しなど） */
  onReplied?: () => void;
  /** 返信の削除が成功したあとに呼ぶ（画面ごとの取り直しのため。省略できる） */
  onDeleted?: () => void;
  /** 案件のスレッド（応答の caseRoom が真）の入力欄で、添付ごとに公開範囲を選ばせる設定 */
  publication?: AttachmentPublicationConfig;
};

function ReplyArea({
  parent,
  reason,
  userId,
  onReplied,
  publication,
}: {
  parent: RoomMessage;
  reason: ReplyBlockedReason | null;
  userId: string | undefined;
  onReplied?: () => void;
  publication?: AttachmentPublicationConfig;
}) {
  if (reason !== null) return <Alert tone="info">{BLOCKED_TEXT[reason]}</Alert>;
  return (
    // スレッドや利用者が替わったら作り直す（入力と下書きを持ち越さない）
    <MessageComposer
      key={`${userId ?? "anonymous"}:thread:${parent.roomId}:${parent.id}`}
      roomId={parent.roomId}
      parentMessageId={parent.id}
      userId={userId}
      onPosted={onReplied}
      publication={publication}
    />
  );
}

function isNotFound(
  error: unknown,
  data: ThreadRepliesData | undefined,
  roomId: string | undefined,
): boolean {
  if (isApiError(error) && error.status === 404) return true;
  return (
    data !== undefined && roomId !== undefined && data.parent.roomId !== roomId
  );
}

function ThreadReplyList({
  parentMessageId,
  targetReplyId,
  onTargetSettled,
  ...list
}: Pick<
  ThreadRepliesProps,
  "parentMessageId" | "targetReplyId" | "onTargetSettled"
> &
  ComponentProps<typeof MessageList>) {
  const target = useTargetReply({
    parentMessageId,
    targetReplyId,
    userId: list.currentUserId,
    ready: list.error === null,
    replies: list.messages,
  });
  const targetRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (target === "found" && targetRef.current !== null)
      onTargetSettled?.(targetRef.current);
  }, [target, targetReplyId, list.currentUserId, onTargetSettled]);

  return (
    <>
      {target === "searching" && <p role="status">対象の返信を探しています</p>}
      {target === "failed" && (
        <Alert tone="error" role="alert">
          対象の返信を表示できませんでした。「以前の返信を表示」で探してください
        </Alert>
      )}
      {target === "missing" && (
        <p role="status">対象の返信は見つかりませんでした</p>
      )}
      <MessageList
        {...list}
        targetMessageId={target === "found" ? targetReplyId : undefined}
        targetRef={targetRef}
      />
    </>
  );
}

export function ThreadReplies({
  parentMessageId,
  targetReplyId,
  onTargetSettled,
  roomId,
  retiredAuthorIds = [],
  onLatestReplyIdChange,
  onReplied,
  onDeleted,
  publication,
}: ThreadRepliesProps) {
  const thread = useThreadReplies(parentMessageId);
  // リアクションのピッカーは、親と返信を通して同時に1つだけ開く
  const [pickerOpenId, setPickerOpenId] = useState<string | null>(null);
  const userId = useSignedInUserId();
  const data = thread.data;
  const notFound = isNotFound(thread.error, data, roomId);
  const detailsStore = useRoomChangeRequestContext()?.store;
  useLayoutEffect(() => {
    if (notFound) detailsStore?.expireSurface(`thread:${parentMessageId}`);
  }, [detailsStore, notFound, parentMessageId]);
  const older = useLoadOlderReplies(parentMessageId);
  const reason = data?.replyBlockedReason ?? null;
  // 見つからない・参加していない（公開チャンネルを読んでいるだけ。親が削除済みでも同じ）ときは、既読の対象にしない
  const readable = !notFound && data?.joined === true;
  const latestId = readable ? data?.replies.at(-1)?.id : undefined;
  // 表示している最新の返信の ID を、外部（既読の送信）へ知らせる同期
  useEffect(() => {
    if (latestId !== undefined) onLatestReplyIdChange?.(latestId);
  }, [latestId, onLatestReplyIdChange]);

  if (thread.isPending) return <p role="status">読み込み中です</p>;
  if (notFound) return <p>スレッドが見つかりません</p>;
  // 取得済みのスレッドがないまま失敗したときは、0件と出さない
  if (data === undefined)
    return (
      <Alert tone="error" role="alert">
        {describeError(thread.error)}
      </Alert>
    );
  // 自分の返信の編集・削除は、参加していて、部屋に書き込めるときだけ。入力欄の可否（reason）とは別に決める
  const canModifyOwn = data.joined && data.roomWritable;
  // リアクションの付け外しも同じ条件（親が削除済みでも、書き込める部屋なら未削除の返信には付けられる）
  return (
    <ChangeRequestSurfaceContext value={`thread:${parentMessageId}`}>
      <div>
        <ul className="mb-4">
          <MessageItem
            message={data.parent}
            retired={isRetiredAuthor(data.parent.author, retiredAuthorIds)}
            canModify={false}
            canReact={canModifyOwn}
            pickerOpen={pickerOpenId === data.parent.id}
            onPickerOpenChange={(open) =>
              setPickerOpenId(open ? data.parent.id : null)
            }
          />
        </ul>
        <OlderRepliesControls
          threadError={thread.isError}
          olderCursor={data.olderCursor}
          older={older}
        />
        <ThreadReplyList
          parentMessageId={parentMessageId}
          targetReplyId={targetReplyId}
          onTargetSettled={onTargetSettled}
          messages={data.replies}
          isPending={false}
          error={thread.error}
          emptyText="まだ返信はありません"
          label="返信一覧"
          retiredAuthorIds={retiredAuthorIds}
          currentUserId={userId}
          canModifyOwn={canModifyOwn}
          canReact={canModifyOwn}
          pickerOpenId={pickerOpenId}
          onPickerOpenIdChange={setPickerOpenId}
          onDeleted={onDeleted}
        />
        <ReplyArea
          parent={data.parent}
          reason={reason}
          userId={userId}
          onReplied={onReplied}
          // 案件でない部屋のスレッドでは、渡されても出さない（スレッド一覧からは、どの部屋のスレッドも同じ部品で開く）
          publication={data.caseRoom ? publication : undefined}
        />
      </div>
    </ChangeRequestSurfaceContext>
  );
}

function OlderRepliesControls({
  threadError,
  olderCursor,
  older,
}: {
  threadError: boolean;
  olderCursor?: string | null;
  older: ReturnType<typeof useLoadOlderReplies>;
}) {
  return (
    <>
      {older.errorMessage !== undefined && (
        <Alert tone="error" role="alert">
          {older.errorMessage}
        </Alert>
      )}
      {!threadError && olderCursor != null && (
        <Button
          variant="secondary"
          disabled={older.loading}
          onClick={() => void older.load()}
        >
          以前の返信を表示
        </Button>
      )}
    </>
  );
}
