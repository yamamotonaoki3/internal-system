// DM の画面（S-06）。上部に相手（表示名・部署・ステータス）、本体は部屋のメッセージ（一覧と入力欄）。
// 相手が無効なら、表示名に「退職者」を添えて入力欄を閉じる。当事者でない・存在しない DM は、区別せず「見つかりません」を出す。
import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import {
  isReadDenial,
  isTransientReadFailure,
} from "../../../lib/read-failure";
import { useSignedInUserId } from "../../auth";
import {
  forgetRoomMessages,
  RoomMessages,
  useRoomReadDenial,
} from "../../messages";
import { RegisterToPersonalSpaceButton } from "../../personal-space";
import {
  isTemporaryRefreshError,
  ProfileCardTrigger,
  StatusBadge,
  StatusRefreshNotice,
} from "../../profile";
import {
  forgetThreadListRows,
  ThreadLayout,
  useThreadParam,
} from "../../threads";
import { useMarkRoomRead } from "../../unread";
import { dmKeys } from "../api/query-keys";
import { describeError, isApiError } from "../describe-error";
import { useDm } from "../hooks/useDm";
import { forgetDmListRow } from "../hooks/useDms";
import { isConflictError } from "../../../services/api-client";

export const DM_ACCESS_LOST_STATE = { roomAccessLost: "dm" } as const;

export function DmAccessLostNotice() {
  const state: unknown = useLocation().state;
  if (
    typeof state !== "object" ||
    state === null ||
    !("roomAccessLost" in state) ||
    state.roomAccessLost !== DM_ACCESS_LOST_STATE.roomAccessLost
  )
    return null;
  return (
    <Alert tone="info" role="status">
      この DM を表示できなくなったため、DM の一覧に移りました
    </Alert>
  );
}

function DmLoadError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  if (isReadDenial(error)) return <p>この DM は見つかりません</p>;
  return (
    <Alert tone="error" role="alert">
      <p>
        DM を読み込めませんでした。<span>{describeError(error)}</span>
      </p>
      {isTransientReadFailure(error) && (
        <Button variant="secondary" onClick={onRetry}>
          もう一度読み込む
        </Button>
      )}
    </Alert>
  );
}

export function DmView({ roomId }: { roomId: string }) {
  const userId = useSignedInUserId();
  return (
    <DmAccess key={`${userId ?? "anonymous"}:${roomId}`} roomId={roomId} />
  );
}

function DmAccess({ roomId }: { roomId: string }) {
  const client = useQueryClient();
  const detailKey = useMemo(() => dmKeys.detail(roomId), [roomId]);
  const { parentMessageId } = useThreadParam();
  const forgetSummaryRows = useCallback(() => {
    forgetDmListRow(client, roomId);
    forgetThreadListRows(client, { roomId });
  }, [client, roomId]);
  const readDenied = isReadDenial(
    useRoomReadDenial(detailKey, roomId, forgetSummaryRows),
  );
  const [denied, setDenied] = useState(false);
  if (readDenied && !denied) setDenied(true);
  useLayoutEffect(() => {
    if (!denied) return;
    const filter = { queryKey: detailKey, exact: true };
    void client.cancelQueries(filter);
    client.removeQueries(filter);
    forgetRoomMessages(client, roomId, parentMessageId);
  }, [client, denied, detailKey, parentMessageId, roomId]);
  const navigate = useNavigate();
  const moved = useRef(false);
  useEffect(() => {
    if (!denied || moved.current) return;
    moved.current = true;
    void navigate("/dms", { replace: true, state: DM_ACCESS_LOST_STATE });
  }, [denied, navigate]);
  if (denied) return <p>この DM は見つかりません</p>;
  return <DmContent roomId={roomId} />;
}

function DmContent({ roomId }: { roomId: string }) {
  const dm = useDm(roomId);
  const queryClient = useQueryClient();
  const [postNotice, setPostNotice] = useState<string | null>(null);
  const read = useMarkRoomRead(roomId);
  const thread = useThreadParam();
  const retryDetail = () => void dm.refetch({ cancelRefetch: false });

  if (dm.isPending) return <p role="status">読み込み中です</p>;
  const refreshFailed = isTemporaryRefreshError(dm.error);
  if (dm.data === undefined || (dm.isError && !refreshFailed))
    return <DmLoadError error={dm.error} onRetry={retryDetail} />;

  const { partner, canPost } = dm.data;

  // 開いている間に相手が無効になると、投稿が 409 になる。知らせて詳細を取り直し、入力欄を閉じる
  function handlePostError(error: unknown) {
    if (!isApiError(error) || !isConflictError(error)) return;
    setPostNotice("相手のアカウントが無効になったため、送信できませんでした");
    // 詳細（入力欄を閉じる）と一覧（サイドバーの相手の表示）を取り直す
    void queryClient.invalidateQueries({ queryKey: dmKeys.all });
  }

  function handlePosted() {
    setPostNotice(null);
    void queryClient.invalidateQueries({ queryKey: dmKeys.list });
  }

  return (
    <ThreadLayout
      roomId={roomId}
      retiredAuthorIds={partner.isActive ? [] : [partner.id]}
    >
      <section className="mx-auto w-full min-w-0 max-w-3xl flex-1 rounded-lg bg-surface p-4 md:p-6">
        {refreshFailed && (
          <div className="mb-4">
            <StatusRefreshNotice />
            {isTransientReadFailure(dm.error) && (
              <Button variant="secondary" onClick={retryDetail}>
                もう一度読み込む
              </Button>
            )}
          </div>
        )}
        <header className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className="text-xl font-bold">
            {partner.isActive ? (
              <ProfileCardTrigger
                userId={partner.id}
                displayName={`@${partner.displayName}`}
              />
            ) : (
              <span>
                @{partner.displayName}
                <span className="text-text-muted">（退職者）</span>
              </span>
            )}
          </h1>
          <span>{partner.department?.name ?? "所属なし"}</span>
          {partner.status !== null && <StatusBadge status={partner.status} />}
          <RegisterToPersonalSpaceButton
            key={roomId}
            targetType="dm"
            targetId={roomId}
            targetLabel="この会話"
          />
        </header>
        {postNotice !== null && (
          <Alert tone="error" role="alert">
            {postNotice}
          </Alert>
        )}
        <RoomMessages
          roomId={roomId}
          canPost={canPost}
          joined
          canModifyOwn={canPost}
          notFoundText="この DM は見つかりません"
          emptyText={`${partner.displayName} さんへの最初のメッセージを送りましょう。相手が不在でも、ログインしたときに読まれます`}
          cannotPostText="相手のアカウントが無効になっているため、送信できません"
          retiredAuthorIds={partner.isActive ? [] : [partner.id]}
          onPosted={handlePosted}
          onPostError={handlePostError}
          onLatestMessageIdChange={read.markRead}
          onOpenThread={thread.open}
        />
        {read.error !== null && (
          <Alert tone="error" role="alert">
            既読の状態を更新できませんでした。{describeError(read.error)}
          </Alert>
        )}
      </section>
    </ThreadLayout>
  );
}
