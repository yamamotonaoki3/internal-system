// スレッドの中身（S-07）：親の投稿・返信の一覧・返信の入力欄。枠（見出し・閉じる・既読）は features/threads の ThreadPane が持つ。
// 4つの状態：読み込み中・取得に失敗（404 は「スレッドが見つかりません」）・0件・あり。
// 返信できない理由（replyBlockedReason）があるときは、入力欄の代わりに案内を出す。表示の制御だけで、認可は投稿のときにサーバーが行う。
// 親は表示だけ（編集・削除は出さない）。自分の返信の編集・削除は、参加していて（joined）部屋に書き込めるとき（roomWritable）だけ出す。返信できない理由（replyBlockedReason）には頼らない（優先順で部屋の理由が隠れるため）。
// renderReplyAction は、返信の行ごとに呼び出し側の操作を足す（#561。案件の「案件全体に共有」は features/cases が出し分ける）。
// 書き込めるか（writable）は、編集・削除と同じ「参加中で部屋に書き込める（アーカイブを確かめた後は偽）」を渡す。
import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { useDisplayReadError } from "../../../lib/query-write-guard";
import {
  isReadDenial,
  isTransientReadFailure,
} from "../../../lib/read-failure";
import {
  REPLY_BLOCKED_REASONS,
  type ReplyBlockedReason,
} from "../../../../../shared/message-rules";
import { useSignedInUserId } from "../../auth";
import type { RoomMessage } from "../api/message-api";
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

/** 返信の行に足す操作へ渡す情報（#561） */
export type ThreadReplyActionContext = {
  reply: RoomMessage;
  parentMessageId: string;
  /** スレッドの部屋（親の部屋。応答の値） */
  roomId: string;
  /** スレッドの部屋の案件の ID（通常のチャンネル・DM は null） */
  caseId: string | null;
  /** 参加中で、部屋に書き込める（アーカイブを確かめた後は偽） */
  writable: boolean;
};

export type RenderReplyAction = (
  context: ThreadReplyActionContext,
) => ReactNode;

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
  onConfirmedDenial?: () => void;
  onAccessLost?: () => void;
  /** 本体の側がアーカイブを確かめた。返信欄を読むだけにする */
  roomArchived?: boolean;
  /** この返信の取得がアーカイブを伝えた */
  onRoomArchived?: () => void;
  /** 案件のスレッド（応答の caseRoom が真）の入力欄で、添付ごとに公開範囲を選ばせる設定 */
  publication?: AttachmentPublicationConfig;
  /** 返信の行ごとに足す操作（#561） */
  renderReplyAction?: RenderReplyAction;
};

function ReplyArea({
  roomId,
  parentMessageId,
  userId,
  onReplied,
  publication,
  locked,
}: {
  roomId: string;
  parentMessageId: string;
  userId: string | undefined;
  onReplied?: () => void;
  publication?: AttachmentPublicationConfig;
  locked: boolean;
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
      locked={locked}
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
  onArchived: () => void,
) {
  const thread = useThreadReplies(parentMessageId, (parentRoomId) => {
    // 今開いている部屋のスレッドでなければ、その部屋の印で読むだけにしない（部屋の指定がない画面は、このスレッドに当てる）
    if (roomId === undefined || parentRoomId === roomId) onArchived();
  });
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
  // 応答の時点で使用中の部屋に参加している場合に、最新の返信を既読にする。
  const latestId =
    visibleData?.joined === true && visibleData.archived !== true
      ? visibleData.replies.at(-1)?.id
      : undefined;
  useEffect(() => {
    if (latestId !== undefined) onLatestReplyIdChange?.(latestId);
  }, [latestId, onLatestReplyIdChange]);
  return { thread, error, hidePosts, notFound, visibleData };
}

export function ThreadReplies(props: ThreadRepliesProps) {
  const userId = useSignedInUserId();
  const [owner, setOwner] = useState({ userId, generation: 0 });
  // 利用者の情報の初回の取得や一時的な消去では作り直さない（作り直すと、進行中の取得と別に取り直しが走る）
  if (userId !== undefined && userId !== owner.userId)
    setOwner({
      userId,
      generation: owner.generation + (owner.userId === undefined ? 0 : 1),
    });
  return (
    // 別の利用者・部屋・スレッドに替わったら作り直し、拒否の状態と「読めた」事実を持ち越さない
    <ThreadAccess
      key={`${owner.generation}:${props.roomId ?? ""}:${props.parentMessageId}`}
      {...props}
      userId={userId}
    />
  );
}

function ThreadAccess({
  onConfirmedDenial,
  onAccessLost,
  ...props
}: ThreadRepliesProps & { userId: string | undefined }) {
  const { parentMessageId, roomId } = props;
  const client = useQueryClient();
  const cache = client.getQueryCache();
  // 一時的な失敗で本文を破棄しても、同じ画面で読めた事実だけは保持する。
  const seen = useRef(false);
  const getAccess = useCallback(() => {
    const state = client.getQueryState<ThreadRepliesData>(
      messageKeys.thread(parentMessageId),
    );
    const data = state?.data;
    if (
      data !== undefined &&
      roomId !== undefined &&
      data.parent.roomId !== roomId
    )
      return null;
    if (data?.caseId == null && isReadDenial(state?.error)) return "denied";
    return data !== undefined ? "read" : null;
  }, [client, parentMessageId, roomId]);
  const subscribe = useCallback(
    (notify: () => void) => {
      const initial = getAccess();
      if (initial === "read") seen.current = true;
      let lastDenied = initial === "denied";
      return cache.subscribe((event) => {
        if (
          event.query !==
          cache.find({
            queryKey: messageKeys.thread(parentMessageId),
            exact: true,
          })
        )
          return;
        const access = getAccess();
        if (access === "read") seen.current = true;
        const denied = access === "denied";
        if (lastDenied === denied) return;
        lastDenied = denied;
        if (access === "denied") onConfirmedDenial?.();
        notify();
      });
    },
    [cache, getAccess, onConfirmedDenial, parentMessageId],
  );
  const readDenied = useSyncExternalStore(
    subscribe,
    () => getAccess() === "denied",
  );
  const [denied, setDenied] = useState(false);
  if (readDenied && !denied) setDenied(true);

  const store = useRoomChangeRequestContext()?.store;
  useLayoutEffect(() => {
    if (!denied) return;
    const filter = {
      queryKey: messageKeys.thread(parentMessageId),
      exact: true,
    };
    store?.expireSurface(`thread:${parentMessageId}`);
    void client.cancelQueries(filter);
    client.removeQueries(filter);
  }, [client, denied, parentMessageId, store]);
  const notified = useRef(false);
  useEffect(() => {
    if (
      !denied ||
      !seen.current ||
      notified.current ||
      onAccessLost === undefined
    )
      return;
    notified.current = true;
    onAccessLost();
  }, [denied, onAccessLost]);

  if (denied) return <p>スレッドが見つかりません</p>;
  return <ThreadContent {...props} />;
}

function ThreadContent({
  parentMessageId,
  targetReplyId,
  onTargetSettled,
  roomId,
  retiredAuthorIds = [],
  onLatestReplyIdChange,
  onReplied,
  onDeleted,
  publication,
  renderReplyAction,
  userId,
  roomArchived = false,
  onRoomArchived,
}: ThreadRepliesProps & { userId: string | undefined }) {
  // アーカイブは一度確かめたら保つ（回復待ちで内容が消えても、返信欄を書き込める状態に戻さない）
  const [archiveSeen, setArchiveSeen] = useState(false);
  const { thread, error, hidePosts, notFound, visibleData } = useThreadRead(
    parentMessageId,
    roomId,
    onLatestReplyIdChange,
    // 新着が描かれる前に、返信欄を読むだけにする
    () => flushSync(() => setArchiveSeen(true)),
  );
  const older = useLoadOlderReplies(parentMessageId);
  const archived = roomArchived || archiveSeen;
  useEffect(() => {
    if (archiveSeen) onRoomArchived?.();
  }, [archiveSeen, onRoomArchived]);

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
          // アーカイブを確かめた後は、古い応答でも編集・削除・リアクションを出さない
          data={archived ? withoutWrite(visibleData) : visibleData}
          hidePosts={hidePosts}
          error={thread.error}
          older={older}
          parentMessageId={parentMessageId}
          targetReplyId={targetReplyId}
          onTargetSettled={onTargetSettled}
          retiredAuthorIds={retiredAuthorIds}
          userId={userId}
          onDeleted={onDeleted}
          renderReplyAction={renderReplyAction}
        />
        <ThreadReplyComposer
          key={`${userId ?? "anonymous"}:${roomId ?? ""}:${parentMessageId}`}
          data={visibleData}
          waitingForRecovery={hidePosts}
          archived={archived}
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
  archived,
}: Pick<ThreadRepliesProps, "parentMessageId" | "onReplied" | "publication"> & {
  data: ThreadRepliesData | undefined;
  waitingForRecovery: boolean;
  userId: string | undefined;
  archived: boolean;
}) {
  const reason = blockedReason(data, archived);
  const [target, setTarget] = useState<ComposerTarget | null>(null);
  // 回復 GET の間は同じ入力欄を保ち、添付の選択を失わない。
  const nextTarget = waitingForRecovery
    ? target
    : composerTarget(data, reason, archived);
  if (
    nextTarget?.roomId !== target?.roomId ||
    nextTarget?.caseRoom !== target?.caseRoom
  )
    setTarget(nextTarget);
  // 案内と入力欄は別の位置に置く。読むだけに替わっても入力欄の部品を作り直さず、書きかけと送信中の結果を保つ
  return (
    <>
      {reason !== null && <Alert tone="info">{BLOCKED_TEXT[reason]}</Alert>}
      {nextTarget !== null && (
        <ReplyArea
          roomId={nextTarget.roomId}
          parentMessageId={parentMessageId}
          userId={userId}
          onReplied={onReplied}
          publication={nextTarget.caseRoom ? publication : undefined}
          locked={reason !== null}
        />
      )}
    </>
  );
}

/** 返信欄を出す先。アーカイブ中は、参加者の書きかけを送れない欄に残すため、返信できなくても出す */
function composerTarget(
  data: ThreadRepliesData | undefined,
  reason: ReplyBlockedReason | null,
  archived: boolean,
): ComposerTarget | null {
  if (data === undefined) return null;
  if (reason !== null && !(archived && data.joined)) return null;
  return { roomId: data.parent.roomId, caseRoom: data.caseRoom };
}

function withoutWrite(
  data: ThreadRepliesData | undefined,
): ThreadRepliesData | undefined {
  return data === undefined ? undefined : { ...data, roomWritable: false };
}

/** 返信できない理由。アーカイブを確かめた後は、古い応答や回復待ちでも読み取り専用にする（削除済みの親の案内は保つ） */
function blockedReason(
  data: ThreadRepliesData | undefined,
  archived: boolean,
): ReplyBlockedReason | null {
  const reason = data?.replyBlockedReason ?? null;
  if (archived && reason !== REPLY_BLOCKED_REASONS.deletedParent)
    return REPLY_BLOCKED_REASONS.readOnly;
  return reason;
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
  renderReplyAction,
}: Pick<
  ThreadRepliesProps,
  | "parentMessageId"
  | "targetReplyId"
  | "onTargetSettled"
  | "onDeleted"
  | "renderReplyAction"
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
  const renderAction = replyActionRenderer(
    renderReplyAction,
    data,
    parentMessageId,
    canModifyOwn,
  );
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
        renderAction={renderAction}
      />
    </>
  );
}

/** 返信の行ごとの操作に、スレッドの部屋・案件・書き込めるかを添える（#561） */
function replyActionRenderer(
  renderReplyAction: RenderReplyAction | undefined,
  data: ThreadRepliesData | undefined,
  parentMessageId: string,
  writable: boolean,
): ((reply: RoomMessage) => ReactNode) | undefined {
  if (renderReplyAction === undefined || data === undefined) return undefined;
  return (reply) =>
    renderReplyAction({
      reply,
      parentMessageId,
      roomId: data.parent.roomId,
      caseId: data.caseId,
      writable,
    });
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
