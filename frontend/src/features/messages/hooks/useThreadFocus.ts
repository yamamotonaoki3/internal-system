import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { RoomMessage } from "../api/message-api";
import { messageKeys } from "../api/query-keys";
import type { ThreadRepliesData } from "./useThreadReplies";

const MAX_AUTO_PAGES = 10;

function findTarget(
  data: ThreadRepliesData | undefined,
  focusId: string | undefined,
): RoomMessage | undefined {
  if (focusId === undefined || data === undefined) return undefined;
  if (data.parent.id === focusId) return data.parent;
  return data.replies.find((reply) => reply.id === focusId);
}

function noticeOf(target: RoomMessage, attachmentId: string | undefined) {
  if (attachmentId !== undefined) {
    if (
      target.deleted ||
      !target.attachments.some(({ id }) => id === attachmentId)
    )
      return "登録したファイルは削除されています";
  } else if (target.deleted) {
    return "整理スペースに登録したメッセージは削除されています";
  }
  return undefined;
}

type ThreadFocus = {
  rowRef: RefObject<HTMLLIElement | null>;
  focusedId: string | undefined;
  markedAttachmentId: string | undefined;
  notice: string | undefined;
};

export function useThreadFocus({
  parentMessageId,
  focusMessageId,
  markedAttachmentId,
  data,
  load,
}: {
  parentMessageId: string;
  focusMessageId: string | undefined;
  markedAttachmentId: string | undefined;
  data: ThreadRepliesData | undefined;
  load: (mode: "automatic") => Promise<boolean>;
}): ThreadFocus {
  const client = useQueryClient();
  const rowRef = useRef<HTMLLIElement>(null);
  const [cappedId, setCappedId] = useState<string>();
  const target = findTarget(data, focusMessageId);
  const focusedId = target?.id;
  const ready = data !== undefined;

  useEffect(() => {
    if (!ready || focusMessageId === undefined) return;
    const key = messageKeys.thread(parentMessageId);
    let active = true;
    async function advance() {
      for (let page = 0; active && page < MAX_AUTO_PAGES; page++) {
        const current = client.getQueryData<ThreadRepliesData>(key);
        if (current?.olderCursor == null || findTarget(current, focusMessageId))
          return;
        if (!(await load("automatic"))) return;
      }
      if (active) setCappedId(focusMessageId);
    }
    // Strict Mode の片付けが先に走った場合は、最初の要求を送らない。
    void Promise.resolve().then(advance);
    return () => {
      active = false;
    };
  }, [client, focusMessageId, load, parentMessageId, ready]);

  useEffect(() => {
    if (focusedId === undefined) return;
    // スレッドを開いたときの見出しへのフォーカスの後で、対象の行に移す。
    const frame = window.requestAnimationFrame(() => {
      rowRef.current?.scrollIntoView?.({ block: "nearest" });
      rowRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusedId, markedAttachmentId]);

  let notice: string | undefined;
  if (target !== undefined) notice = noticeOf(target, markedAttachmentId);
  else if (ready && focusMessageId !== undefined) {
    if (data.olderCursor == null) notice = "目的のメッセージが見つかりません";
    else if (cappedId === focusMessageId)
      notice = "目的の返信は、さらに前にあります";
  }
  return { rowRef, focusedId, markedAttachmentId, notice };
}
