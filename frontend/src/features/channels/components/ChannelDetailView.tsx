// チャンネルの詳細（S-05）。名前・説明・公開範囲・メッセージ・参加者を出す。参加中で読み取り専用でなければ、招待（S-12）を開ける。
// 管理できる人には、ヘッダーの「⋯」から名前・説明の編集とアーカイブを出す（#143）。アーカイブしたら、チャンネルの一覧へ移る。
// 案件専用チャンネル（#148）は、案件の画面（S-17）へ置き換えて移る（?thread= は引き継ぐ）。通知・スレッドの一覧・未読のリンクなど、
// /channels/<部屋> を作るどの入口からでも案件の画面で開くため。案件の ID は応答の値で受け取り、features/cases を参照しない。
import {
  useIsMutating,
  useQueryClient,
  type QueryCache,
  type QueryClient,
} from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { isTransientReadFailure } from "../../../lib/read-failure";
import { WriteStopContext } from "../../../lib/write-stop";
import { isConflictError } from "../../../services/api-client";
import { useSession, useSignedInUserId } from "../../auth";
import { StartDmButton } from "../../dms";
import {
  AnnouncementModerationProvider,
  ChangeRequestMarksNotice,
  RoomChangeRequestsProvider,
  RoomMessagesContent,
  useRoomRead,
} from "../../messages";
import { RegisterToPersonalSpaceButton } from "../../personal-space";
import { ThreadLayout, useThreadParam } from "../../threads";
import { useMarkRoomRead } from "../../unread";
import type { ChannelDetail } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";
import { describeError, isApiError } from "../describe-error";
import { useChannelDetail } from "../hooks/useChannelDetail";
import { useForgetDeletedChannel } from "../hooks/useForgetDeletedChannel";
import { useJoinChannel } from "../hooks/useJoinChannel";
import { archiveChannelMutationKey } from "../hooks/useManageChannel";
import { ChannelInviteDialog } from "./ChannelInviteDialog";
import { ChannelManageMenu } from "./ChannelManageMenu";

const ARCHIVED_NOTICE =
  "このチャンネルはアーカイブされています。読むことだけできます";
const DEPARTMENT_READ_ONLY_NOTICE =
  "部署が無効のため、このチャンネルは読み取り専用です";

/** 詳細のキャッシュごとに、最後に実際に取得した（手での書き込みを除く）archived。画面を閉じても残す */
const lastFetchedArchived = new WeakMap<object, boolean>();

const recordedCaches = new WeakSet<QueryCache>();

/**
 * 詳細の実際の取得の成功（手での書き込みを除く）を、画面の寿命とは別に記録する。編集の「最新の内容を読み込む」は、
 * 画面を離れた後も取得を続けるため、画面の購読だけでは取りこぼす。キャッシュごとに 1 回だけ購読する
 */
function recordFetchedArchived(cache: QueryCache) {
  if (recordedCaches.has(cache)) return;
  recordedCaches.add(cache);
  cache.subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const key = event.query.queryKey;
    if (event.action.manual || key[0] !== "channels" || key[1] !== "detail")
      return;
    const data = event.query.state.data as ChannelDetail | undefined;
    lastFetchedArchived.set(event.query, data?.archived === true);
  });
}

function fetchedArchivedBefore(queryClient: QueryClient, channelId: string) {
  const query = queryClient
    .getQueryCache()
    .find({ queryKey: channelKeys.detail(channelId), exact: true });
  return query !== undefined && lastFetchedArchived.get(query) === true;
}

/** アーカイブの後に移る一覧へ渡す、完了の表示の印（pages/ChannelsPage.tsx が読む） */
export const CHANNEL_ARCHIVED_STATE = { channelArchived: true } as const;
export const CHANNEL_ACCESS_LOST_STATE = { roomAccessLost: "channel" } as const;

export function ChannelAccessDeniedNotice() {
  const state: unknown = useLocation().state;
  if (
    typeof state !== "object" ||
    state === null ||
    !("roomAccessLost" in state) ||
    state.roomAccessLost !== CHANNEL_ACCESS_LOST_STATE.roomAccessLost
  )
    return null;
  return (
    <Alert tone="info" role="status">
      このチャンネルを表示できなくなったため、チャンネルの一覧に移りました
    </Alert>
  );
}

export function ChannelDetailView({ channelId }: { channelId: string }) {
  const userId = useSignedInUserId();
  const [initialUser, setInitialUser] = useState(userId);
  // セッションの初回取得だけで、開いた操作や参加者の購読を作り直さない。
  if (initialUser === undefined && userId !== undefined) setInitialUser(userId);
  return (
    <ChannelDetailAccess
      key={`${userId === initialUser ? "initial" : (userId ?? "anonymous")}:${channelId}`}
      channelId={channelId}
    />
  );
}

function ChannelDetailAccess({ channelId }: { channelId: string }) {
  const active = useRef(true);
  const { parentMessageId } = useThreadParam();
  const loss = useForgetDeletedChannel(channelId, parentMessageId);
  const navigate = useNavigate();
  const archiving =
    useIsMutating({
      mutationKey: archiveChannelMutationKey(channelId),
      exact: true,
    }) > 0;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  function onArchived() {
    if (!active.current) return;
    active.current = false;
    void navigate("/channels", { state: CHANNEL_ARCHIVED_STATE });
  }
  useEffect(() => {
    if (loss === "lost" && !archiving && active.current) {
      active.current = false;
      void navigate("/channels", {
        replace: true,
        state: CHANNEL_ACCESS_LOST_STATE,
      });
    }
  }, [loss, archiving, navigate]);
  if (loss === "lost")
    return archiving ? null : <p>チャンネルが見つかりません</p>;
  if (loss !== null)
    return (
      <div>
        <Alert tone="warning" role="alert">
          {loss === "deleted-while-open"
            ? "このチャンネルは削除されました"
            : "このチャンネルは削除済みです"}
        </Alert>
        <Link
          className="inline-flex min-h-11 items-center text-primary underline md:min-h-10"
          to="/channels"
        >
          チャンネル一覧へ戻る
        </Link>
      </div>
    );
  return <ChannelDetailQueries channelId={channelId} onArchived={onArchived} />;
}

function ChannelDetailQueries({
  channelId,
  onArchived,
}: {
  channelId: string;
  onArchived: () => void;
}) {
  const channel = useChannelDetail(channelId);
  const location = useLocation();
  const data = channel.data;
  // 前に開いたときの詳細は、取り直しに失敗しても残る。閲覧と参加をこの画面の成功応答で確かめるまでは、
  // 端末の下書きを出す入力欄を作らない。確かめた後の一時的な失敗では保つ
  const [confirmed, setConfirmed] = useState(false);
  if (!confirmed && channel.isFetchedAfterMount && channel.isSuccess)
    setConfirmed(true);
  // この画面で実際に取得した詳細（初回を含む）が、アーカイブ中だった。手でのキャッシュの書き込みは数えない
  const [archivedFetched, setArchivedFetched] = useState(false);
  const queryClient = useQueryClient();
  useLayoutEffect(() => {
    const cache = queryClient.getQueryCache();
    recordFetchedArchived(cache);
    return cache.subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const detail = cache.find<ChannelDetail>({
        queryKey: channelKeys.detail(channelId),
        exact: true,
      });
      if (
        event.action.manual ||
        event.query.queryHash !== detail?.queryHash ||
        !detail.state.data?.archived
      )
        return;
      // 描画の後の反映では、その間に再認証や通信の復帰を待つ書き込みが送られるため、その場で反映する
      flushSync(() => setArchivedFetched(true));
    });
  }, [queryClient, channelId]);
  // この画面で読めるまでは、前の画面で実際に取得した詳細だけが、アーカイブ中の根拠になる（手で書いた値は含めない）
  const archivedTrusted =
    !confirmed && fetchedArchivedBefore(queryClient, channelId);
  const refreshFailed = isTransientReadFailure(channel.error);
  const retryNotice = refreshFailed ? (
    <Alert tone="error" role="alert">
      <p>
        チャンネルの情報を読み込めませんでした。
        <span>{describeError(channel.error)}</span>
      </p>
      <Button
        variant="secondary"
        onClick={() => void channel.refetch({ cancelRefetch: false })}
      >
        もう一度読み込む
      </Button>
    </Alert>
  ) : null;

  // 前に開いたときの詳細は、削除や権限の喪失の後も残る。この画面で応答が返るまでは、名前・説明を描画しない。
  if (channel.isPending || !channel.isFetchedAfterMount)
    return <p role="status">読み込み中です</p>;
  if (data === undefined || (channel.isError && !refreshFailed)) {
    // 閲覧資格がないときは存在しないチャンネルと同じ 404 になる。
    if (isApiError(channel.error) && channel.error.status === 404)
      return <p>チャンネルが見つかりません</p>;
    if (retryNotice !== null) return retryNotice;
    return (
      <Alert tone="error" role="alert">
        {describeError(channel.error)}
      </Alert>
    );
  }

  if (data.caseId !== null)
    return <Navigate replace to={`/cases/${data.caseId}${location.search}`} />;
  return (
    <ChannelRoomQueries
      data={data}
      confirmed={confirmed}
      archivedFetched={archivedFetched}
      archivedTrusted={archivedTrusted}
      onArchived={onArchived}
      notice={retryNotice}
    />
  );
}

function ChannelRoomQueries({
  data,
  confirmed,
  archivedFetched,
  archivedTrusted,
  onArchived,
  notice,
}: {
  data: ChannelDetail;
  /** この画面の成功応答で、詳細を読めた */
  confirmed: boolean;
  /** この画面で取得した詳細が、アーカイブ中だった */
  archivedFetched: boolean;
  /** この画面ではまだ読めていないが、前に実際に取得した詳細がアーカイブ中だった */
  archivedTrusted: boolean;
  onArchived: () => void;
  notice: ReactNode;
}) {
  const queryClient = useQueryClient();
  // アーカイブを一度確かめたら、開き直すまで読むだけを保つ。詳細の取り直しの失敗・古い応答で書き込みを戻さないため、
  // 詳細のキャッシュとは別に、確かめた事実だけを持つ
  const [archiveSeen, setArchiveSeen] = useState(false);
  // 詳細が先に伝えた場合も同じ記録に入れる（前に開いたときの詳細と、手で書き込んだ詳細は数えない）
  if (archivedFetched && !archiveSeen) setArchiveSeen(true);
  // 切り替えの時点で待っている書き込み（再認証・通信の復帰など）は、この合図を確かめて送らない
  const [writeStop] = useState(() => new AbortController());
  useLayoutEffect(() => {
    if (archiveSeen) writeStop.abort();
  }, [archiveSeen, writeStop]);
  // 取り足しは開始時の関数を持ち続けるため、詳細を取り直すかは、通知を受けた時点の状態で決める
  const detailArchived = useRef(false);
  useLayoutEffect(() => {
    if (archivedFetched) detailArchived.current = true;
  }, [archivedFetched]);
  function confirmArchived() {
    writeStop.abort();
    setArchiveSeen(true);
    if (detailArchived.current) return;
    void queryClient.invalidateQueries(
      { queryKey: channelKeys.detail(data.id), exact: true },
      { cancelRefetch: false },
    );
  }
  // 一覧の応答と一緒に届く新着が描かれる前に、書き込みと既読の送信を止める
  const roomRead = useRoomRead(data.roomId, false, () =>
    flushSync(confirmArchived),
  );
  // 表示に使う archived は、この画面での確定と、前に実際に取得した値だけで決める（キャッシュの archived は読まない）
  const channel =
    archiveSeen || archivedTrusted
      ? {
          ...data,
          archived: true,
          canPost: false,
          manage: { ...data.manage, canArchive: false },
        }
      : data.archived
        ? { ...data, archived: false }
        : data;
  return (
    <WriteStopContext value={writeStop.signal}>
      <ChannelDetailContent
        data={channel}
        confirmed={confirmed}
        roomRead={roomRead}
        onArchived={onArchived}
        channelNotice={notice}
        onRoomArchived={archiveSeen ? undefined : confirmArchived}
      />
    </WriteStopContext>
  );
}

function ChannelDetailContent({
  data,
  confirmed,
  roomRead,
  onArchived,
  channelNotice,
  onRoomArchived,
}: {
  data: ChannelDetail;
  confirmed: boolean;
  roomRead: ReturnType<typeof useRoomRead>;
  onArchived: () => void;
  channelNotice: ReactNode;
  /** スレッドの返信が先にアーカイブを伝えたとき（確かめた後は渡さない） */
  onRoomArchived?: () => void;
}) {
  const session = useSession();
  const queryClient = useQueryClient();
  const selfId = session.data?.user.id;
  const moderationSelfId = useSignedInUserId();
  const canMarkRead = data.joined && !data.archived;
  const read = useMarkRoomRead(data.id, canMarkRead);
  const thread = useThreadParam();
  const readOnly = data.readOnly || data.archived;
  const readOnlyNotice = data.archived
    ? ARCHIVED_NOTICE
    : DEPARTMENT_READ_ONLY_NOTICE;
  const canModifyOwn = data.joined && !readOnly;
  const canPost = data.canPost && !readOnly;
  const canModerate = data.moderation !== null && !readOnly;
  const scopeKey = `${data.roomId}:${moderationSelfId ?? "anonymous"}`;
  const marksNotice =
    data.isAnnouncement === true ? <ChangeRequestMarksNotice /> : null;

  function handleWriteError(error: unknown) {
    // 添付のアップロードに失敗した場合は、cause に API の応答がある。
    const cause = error instanceof Error ? error.cause : undefined;
    if (!isConflictError(error) && !isConflictError(cause)) return;
    void queryClient.invalidateQueries({
      queryKey: channelKeys.detail(data.id),
      exact: true,
    });
  }

  return (
    <RoomChangeRequestsProvider
      roomId={data.roomId}
      selfId={moderationSelfId}
      parentMessageId={thread.parentMessageId}
    >
      <AnnouncementModerationProvider
        key={canModerate ? scopeKey : undefined}
        selfId={moderationSelfId}
        enabled={canModerate}
        role={data.moderation}
      >
        {({ notice, dialog }) => (
          <ThreadLayout
            roomId={data.roomId}
            markRead={!data.archived}
            roomArchived={data.archived}
            onRoomArchived={onRoomArchived}
            threadNotice={
              <>
                {notice}
                {marksNotice}
              </>
            }
          >
            <section className="mx-auto w-full min-w-0 max-w-3xl flex-1 rounded-lg bg-surface p-4 md:p-6">
              {channelNotice}
              <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                <h1 className="text-2xl font-bold">{data.name}</h1>
                <div className="flex flex-wrap items-start gap-2">
                  {!data.archived && (
                    <RegisterToPersonalSpaceButton
                      key={data.id}
                      targetType="channel"
                      targetId={data.id}
                      targetLabel={`チャンネル「${data.name}」`}
                    />
                  )}
                  <ChannelManageMenu channel={data} onArchived={onArchived} />
                </div>
              </div>
              {thread.parentMessageId === null && (
                <>
                  {notice}
                  {marksNotice}
                </>
              )}
              {dialog}
              <p className="mb-4 text-sm text-text-muted">
                {data.visibility === "private"
                  ? "非公開のチャンネル"
                  : "公開チャンネル"}
                {data.archived && "（アーカイブ中）"}
              </p>
              {data.description !== "" && (
                <p className="mb-4">{data.description}</p>
              )}
              {!data.joined &&
                (readOnly ? (
                  <Alert tone="info">{readOnlyNotice}</Alert>
                ) : (
                  <ChannelJoin channelId={data.id} onError={handleWriteError} />
                ))}
              <RoomMessagesContent
                roomId={data.roomId}
                read={roomRead}
                canPost={canPost}
                // 一覧の部品では入力欄の有無だけに使う
                joined={data.joined && confirmed}
                {...(readOnly ? { cannotPostText: readOnlyNotice } : {})}
                // 自分の投稿の編集・削除は、投稿の権限（お知らせ専用など）とは別。参加中で、読み取り専用でなければ出す
                canModifyOwn={canModifyOwn}
                // 部署の無効化だけでは残さない（アーカイブのときだけ）
                preserveUnsentDraft={data.archived}
                onPostError={handleWriteError}
                // 未読の対象は使用中の参加チャンネル。
                onLatestMessageIdChange={
                  canMarkRead ? read.markRead : undefined
                }
                onOpenThread={thread.open}
                renderAuthorProfileActions={(author) =>
                  // 自分には出さない。セッションが届くまでは自分か判別できないため出さない（#243 AC-2・C-216。CaseTodoPerson と同じ）。
                  selfId === undefined || author.id === selfId ? null : (
                    <StartDmButton
                      partnerUserId={author.id}
                      partnerDisplayName={author.displayName}
                    />
                  )
                }
              />
              {read.error !== null && (
                <Alert tone="error" role="alert">
                  既読の状態を更新できませんでした。{describeError(read.error)}
                </Alert>
              )}
              {data.joined && <ChannelMembers channel={data} selfId={selfId} />}
            </section>
          </ThreadLayout>
        )}
      </AnnouncementModerationProvider>
    </RoomChangeRequestsProvider>
  );
}

function ChannelJoin({
  channelId,
  onError,
}: {
  channelId: string;
  onError: (error: unknown) => void;
}) {
  const join = useJoinChannel();
  return (
    <div className="mb-4">
      <Button
        disabled={join.isPending}
        onClick={() => join.mutate(channelId, { onError })}
      >
        参加する
      </Button>
      {join.isError && (
        <div className="mt-2">
          <Alert tone="error" role="alert">
            {describeError(join.error)}
          </Alert>
        </div>
      )}
    </div>
  );
}

/** 参加者の一覧と、招待（S-12）の入口。参加中のときだけ出す */
function ChannelMembers({
  channel,
  selfId,
}: {
  channel: ChannelDetail;
  selfId: string | undefined;
}) {
  const [inviting, setInviting] = useState(false);
  return (
    <div>
      <h2 className="mb-2 font-bold">参加者（{channel.memberCount}人）</h2>
      <ul>
        {channel.members?.map((member) => (
          <li key={member.id}>
            {member.displayName}
            {selfId !== undefined && member.id !== selfId && (
              <StartDmButton
                partnerUserId={member.id}
                partnerDisplayName={member.displayName}
              />
            )}
          </li>
        ))}
      </ul>
      {/* 表示の制御だけ。招待してよいかはサーバーが判定する */}
      {!channel.readOnly && !channel.archived && (
        <Button variant="secondary" onClick={() => setInviting(true)}>
          招待
        </Button>
      )}
      {inviting && !channel.archived && (
        <ChannelInviteDialog
          channelId={channel.id}
          channelName={channel.name}
          onClose={() => setInviting(false)}
        />
      )}
    </div>
  );
}
