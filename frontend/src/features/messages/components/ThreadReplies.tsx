// スレッドの中身（S-07）：親の投稿・返信の一覧・返信の入力欄。枠（見出し・閉じる・既読）は features/threads の ThreadPane が持つ。
// 4つの状態：読み込み中・取得に失敗（404 は「スレッドが見つかりません」）・0件・あり。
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
import { useDisplayReadError } from "../../../lib/query-write-guard";
import { isTransientReadFailure } from "../../../lib/read-failure";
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
import { messageKeys } from "../api/query-keys";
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
import { MessageList, useOpenMessageDetailIds } from "./MessageList";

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
  roomId,
  parentMessageId,
  userId,
  onReplied,
  publication,
}: {
  roomId: string;
  parentMessageId: string;
  userId: string | undefined;
  onReplied?: () => void;
  publication?: AttachmentPublicationConfig;
}) {
  return (
    // スレッドや利用者が替わったら作り直す（入力と下書きを持ち越さない）
    <MessageComposer
      key={`${userId ?? "anonymous"}:thread:${roomId}:${parentMessageId}`}
      roomId={roomId}
      parentMessageId={parentMessageId}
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
    ready: list.error === null && list.messages !== undefined,
    replies: list.messages,
  });
  const targetRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (target === "found" && targetRef.current !== null)
      onTargetSettled?.(targetRef.current);
  }, [target, targetReplyId, list.currentUserId, onTargetSettled]);

  return (
    <>
      {list.messages !== undefined && target === "searching" && (
        <p role="status">対象の返信を探しています</p>
      )}
      {list.messages !== undefined && target === "failed" && (
        <Alert tone="error" role="alert">
          対象の返信を表示できませんでした。「以前の返信を表示」で探してください
        </Alert>
      )}
      {list.messages !== undefined && target === "missing" && (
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

function useThreadRead(
  parentMessageId: string,
  roomId: string | undefined,
  onLatestReplyIdChange: ThreadRepliesProps["onLatestReplyIdChange"],
) {
  const thread = useThreadReplies(parentMessageId);
  const data = thread.data;
  const notFound = isNotFound(thread.error, data, roomId);
  const error = useDisplayReadError(
    messageKeys.thread(parentMessageId),
    thread.error,
  );
  const hidePosts = isTransientReadFailure(error) && data?.caseId == null;
  const visibleData = notFound || hidePosts ? undefined : data;
  const detailsStore = useRoomChangeRequestContext()?.store;
  useLayoutEffect(() => {
    if (notFound) detailsStore?.expireSurface(`thread:${parentMessageId}`);
  }, [detailsStore, notFound, parentMessageId]);
  // 参加している部屋で、表示した最新の返信だけを既読の対象にする。
  const latestId =
    visibleData?.joined === true ? visibleData.replies.at(-1)?.id : undefined;
  useEffect(() => {
    if (latestId !== undefined) onLatestReplyIdChange?.(latestId);
  }, [latestId, onLatestReplyIdChange]);
  return { thread, error, hidePosts, notFound, visibleData };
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
  const userId = useSignedInUserId();
  const { thread, error, hidePosts, notFound, visibleData } = useThreadRead(
    parentMessageId,
    roomId,
    onLatestReplyIdChange,
  );
  const older = useLoadOlderReplies(parentMessageId);

  if (thread.isPending && !hidePosts)
    return <p role="status">読み込み中です</p>;
  if (notFound) return <p>スレッドが見つかりません</p>;
  return (
    <ChangeRequestSurfaceContext value={`thread:${parentMessageId}`}>
      <div>
        {visibleData === undefined && (
          <ThreadLoadError
            error={error}
            onRetry={() => void thread.refetch({ cancelRefetch: false })}
          />
        )}
        <ThreadPosts
          key={`${roomId ?? ""}:${parentMessageId}`}
          data={visibleData}
          hidePosts={hidePosts}
          error={thread.error}
          older={older}
          parentMessageId={parentMessageId}
          targetReplyId={targetReplyId}
          onTargetSettled={onTargetSettled}
          retiredAuthorIds={retiredAuthorIds}
          userId={userId}
          onDeleted={onDeleted}
        />
        <ThreadReplyComposer
          key={`${userId ?? "anonymous"}:${roomId ?? ""}:${parentMessageId}`}
          data={visibleData}
          waitingForRecovery={hidePosts}
          parentMessageId={parentMessageId}
          userId={userId}
          onReplied={onReplied}
          publication={publication}
        />
      </div>
    </ChangeRequestSurfaceContext>
  );
}

function ThreadLoadError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <Alert tone="error" role="alert">
      <p>
        スレッドを読み込めませんでした。<span>{describeError(error)}</span>
      </p>
      {isTransientReadFailure(error) && (
        <Button variant="secondary" onClick={onRetry}>
          もう一度読み込む
        </Button>
      )}
    </Alert>
  );
}

type ComposerTarget = { roomId: string; caseRoom: boolean };

function ThreadReplyComposer({
  data,
  waitingForRecovery,
  parentMessageId,
  userId,
  onReplied,
  publication,
}: Pick<ThreadRepliesProps, "parentMessageId" | "onReplied" | "publication"> & {
  data: ThreadRepliesData | undefined;
  waitingForRecovery: boolean;
  userId: string | undefined;
}) {
  const reason = data?.replyBlockedReason ?? null;
  const [target, setTarget] = useState<ComposerTarget | null>(null);
  // 回復 GET の間は同じ入力欄を保ち、添付の選択を失わない。
  const nextTarget = waitingForRecovery
    ? target
    : data !== undefined && reason === null
      ? { roomId: data.parent.roomId, caseRoom: data.caseRoom }
      : null;
  if (
    nextTarget?.roomId !== target?.roomId ||
    nextTarget?.caseRoom !== target?.caseRoom
  )
    setTarget(nextTarget);
  if (reason !== null) return <Alert tone="info">{BLOCKED_TEXT[reason]}</Alert>;
  if (nextTarget === null) return null;
  return (
    <ReplyArea
      roomId={nextTarget.roomId}
      parentMessageId={parentMessageId}
      userId={userId}
      onReplied={onReplied}
      publication={nextTarget.caseRoom ? publication : undefined}
    />
  );
}

function ThreadPosts({
  data,
  hidePosts,
  error,
  older,
  parentMessageId,
  targetReplyId,
  onTargetSettled,
  retiredAuthorIds,
  userId,
  onDeleted,
}: Pick<
  ThreadRepliesProps,
  "parentMessageId" | "targetReplyId" | "onTargetSettled" | "onDeleted"
> & {
  data: ThreadRepliesData | undefined;
  hidePosts: boolean;
  error: unknown;
  older: ReturnType<typeof useLoadOlderReplies>;
  retiredAuthorIds: readonly string[];
  userId: string | undefined;
}) {
  // リアクションのピッカーは、親と返信を通して同時に1つだけ開く
  const [pickerOpenId, setPickerOpenId] = useState<string | null>(null);
  const openIds = useOpenMessageDetailIds();
  const parent = data?.parent;
  // 自分の返信の編集・削除は、参加していて、部屋に書き込めるときだけ。入力欄の可否（reason）とは別に決める
  const canModifyOwn = data?.joined === true && data.roomWritable;
  // リアクションの付け外しも同じ条件（親が削除済みでも、書き込める部屋なら未削除の返信には付けられる）
  return (
    <>
      {(parent !== undefined || openIds.includes(parentMessageId)) && (
        <ul className="mb-4">
          {parent === undefined ? (
            <MessageItem
              detailMessageId={parentMessageId}
              retired={false}
              canModify={false}
            />
          ) : (
            <MessageItem
              message={parent}
              retired={isRetiredAuthor(parent.author, retiredAuthorIds)}
              canModify={false}
              canReact={canModifyOwn}
              pickerOpen={pickerOpenId === parent.id}
              onPickerOpenChange={(open) =>
                setPickerOpenId(open ? parent.id : null)
              }
            />
          )}
        </ul>
      )}
      {(data !== undefined ||
        (hidePosts && older.discardedAfterReadFailure)) && (
        <OlderRepliesControls
          threadError={data === undefined || error !== null}
          olderCursor={data?.olderCursor}
          older={older}
        />
      )}
      <ThreadReplyList
        parentMessageId={parentMessageId}
        targetReplyId={targetReplyId}
        onTargetSettled={onTargetSettled}
        messages={data?.replies}
        hiddenDetailIds={openIds.filter((id) => id !== parentMessageId)}
        preserveEdits={hidePosts || canModifyOwn}
        isPending={false}
        error={data === undefined ? null : error}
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
    </>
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
  const showError =
    older.errorMessage !== undefined &&
    (!older.discardedAfterReadFailure || threadError);
  return (
    <>
      {showError && (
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
