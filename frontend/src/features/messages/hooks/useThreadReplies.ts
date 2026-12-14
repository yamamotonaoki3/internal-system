// スレッドの返信を、2秒ごとに「最後のID以降」で取り足す（EP-1-07。部屋と同じ取り方）。
// 返信は Query のキャッシュだけに持つ。親と「返信できない理由」は、応答のたびに最新に置き換える（親の削除・編集が2秒以内に届く）。
// 返信が0件のあいだは、最新の一覧を取り直す。続きがある（hasMore）間は待たずに続けて取る。
import { focusManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { discardOnReadFailure } from "../../../lib/query-write-guard";
import {
  fetchLatestReplies,
  fetchRepliesAfter,
  type RoomMessage,
  type ThreadRepliesPage,
} from "../api/message-api";
import { messageKeys } from "../api/query-keys";
import { MESSAGE_POLL_INTERVAL_MS } from "../polling";
import {
  catchUpMessages,
  messagePollingOptions,
  useRefetchWhenVisible,
} from "./message-polling";

export type ThreadRepliesData = {
  parent: RoomMessage;
  /** ID昇順 */
  replies: RoomMessage[];
  olderCursor?: string | null;
  replyBlockedReason: ThreadRepliesPage["replyBlockedReason"];
  joined: boolean;
  roomWritable: boolean;
  archived?: true | undefined;
  /** スレッドの部屋が案件専用チャンネルか（添付の公開範囲の選択を出すかに使う） */
  caseRoom: boolean;
  /** スレッドの部屋の案件の ID（通常のチャンネル・DM は null）。返信の 403・404 の後の資格の確かめに使う（#339） */
  caseId: string | null;
};

async function fetchThreadReplies(
  parentMessageId: string,
  current: ThreadRepliesData | undefined,
  signal: AbortSignal,
  onArchived: ((parentRoomId: string) => void) | undefined,
): Promise<ThreadRepliesData> {
  // 印は受けたページごとに確かめる（部屋の取り足しと同じ理由）。親の部屋も伝え、別の部屋の印かは使う側が見分ける
  const noticeArchived = (page: {
    archived?: boolean | undefined;
    parent: RoomMessage;
  }) => {
    if (page.archived === true && !signal.aborted)
      onArchived?.(page.parent.roomId);
  };
  if (current === undefined || current.replies.length === 0) {
    const { items, ...latest } = await fetchLatestReplies(parentMessageId, {
      signal,
    });
    noticeArchived(latest);
    return { ...latest, replies: items };
  }
  const { messages, lastPage } = await catchUpMessages(
    current.replies,
    async (after) => {
      signal.throwIfAborted();
      const page = await fetchRepliesAfter(parentMessageId, after, { signal });
      noticeArchived(page);
      return page;
    },
  );
  if (lastPage === undefined) return { ...current, replies: messages };
  return {
    parent: lastPage.parent,
    replies: messages,
    olderCursor: current.olderCursor,
    replyBlockedReason: lastPage.replyBlockedReason,
    joined: lastPage.joined,
    roomWritable: lastPage.roomWritable,
    archived: lastPage.archived,
    caseRoom: lastPage.caseRoom,
    caseId: lastPage.caseId,
  };
}

export function useThreadReplies(
  parentMessageId: string,
  /** 取得に成功したページがアーカイブ中だと伝えるたびに呼ぶ。引数は、その応答の親の部屋 */
  onArchived?: (parentRoomId: string) => void,
) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => messageKeys.thread(parentMessageId),
    [parentMessageId],
  );
  useRefetchWhenVisible(queryKey);
  const thread = useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      const current = queryClient.getQueryData<ThreadRepliesData>(queryKey);
      return discardOnReadFailure(
        queryClient,
        queryKey,
        signal,
        () => fetchThreadReplies(parentMessageId, current, signal, onArchived),
        current?.caseId == null,
      );
    },
    ...messagePollingOptions,
    refetchInterval: false,
  });
  useEffect(() => {
    // キャッシュを更新しても次回の定期取得の時刻が動かないようにする。
    const timer = window.setInterval(() => {
      const state = queryClient.getQueryState(queryKey);
      if (
        state === undefined ||
        !focusManager.isFocused() ||
        messagePollingOptions.refetchInterval({ state }) === false
      )
        return;
      void queryClient.refetchQueries(
        { queryKey, type: "active", exact: true },
        { cancelRefetch: false },
      );
    }, MESSAGE_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [queryClient, queryKey]);
  return thread;
}
