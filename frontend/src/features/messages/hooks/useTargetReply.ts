import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { messageKeys } from "../api/query-keys";
import { captureSession, isSameSession } from "./replace-message-reactions";
import { useLoadOlderReplies } from "./useLoadOlderReplies";
import type { ThreadRepliesData } from "./useThreadReplies";

type SearchStatus = "searching" | "found" | "missing" | "failed";

export function useTargetReply({
  parentMessageId,
  targetReplyId,
  userId,
  ready,
  replies,
}: {
  parentMessageId: string;
  targetReplyId: string | undefined;
  userId: string | undefined;
  ready: boolean;
  replies: ThreadRepliesData["replies"] | undefined;
}): SearchStatus | null {
  const client = useQueryClient();
  // 手動取得に、自動探索の読み込みとエラーを表示しない。
  const { load } = useLoadOlderReplies(parentMessageId);
  const round = useMemo(
    () => ({ parentMessageId, targetReplyId, userId }),
    [parentMessageId, targetReplyId, userId],
  );
  const [settled, setSettled] = useState<{
    round: typeof round;
    status: SearchStatus;
  } | null>(null);

  useEffect(() => {
    if (!ready || round.targetReplyId === undefined) return;
    const { targetReplyId, parentMessageId } = round;
    const controller = new AbortController();
    const session = captureSession(client);
    const seen = new Set<string>();
    const key = messageKeys.thread(parentMessageId);
    const current = () => client.getQueryData<ThreadRepliesData>(key);
    const isCurrent = () =>
      !controller.signal.aborted && isSameSession(client, session);

    async function search(): Promise<SearchStatus> {
      let page = current();
      while (isCurrent() && page !== undefined) {
        if (page.replies.some(({ id }) => id === targetReplyId)) return "found";
        const cursor = page.olderCursor;
        if (cursor == null) return "missing";
        if (seen.has(cursor)) return "failed";
        seen.add(cursor);
        await load(controller.signal);
        page = current();
        if (page?.olderCursor === cursor) return "failed";
      }
      return "failed";
    }

    void search()
      .then((status) => {
        if (isCurrent()) setSettled({ round, status });
      })
      .catch((error: unknown) => {
        reportError(error);
        if (!controller.signal.aborted) setSettled({ round, status: "failed" });
      });
    return () => controller.abort();
  }, [client, load, ready, round]);

  if (!ready || targetReplyId === undefined) return null;
  if (replies?.some(({ id }) => id === targetReplyId)) return "found";
  // キャッシュに届いても、一覧に反映されるまでは対象行へフォーカスできない。
  return settled?.round === round && settled.status !== "found"
    ? settled.status
    : "searching";
}
