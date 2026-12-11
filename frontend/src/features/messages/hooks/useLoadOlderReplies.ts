import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import {
  discardDataOfFailedQuery,
  findQueryWriteBlock,
  setQueryDataUnlessBlocked,
  trackReadGeneration,
  type QueryWriteBlock,
} from "../../../lib/query-write-guard";
import { fetchOlderReplies } from "../api/message-api";
import { messageKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";
import { mergeMessages } from "../merge-messages";
import { captureSession, isSameSession } from "./replace-message-reactions";
import { useRoomChangeRequestContext } from "./useRoomChangeRequests";
import type { ThreadRepliesData } from "./useThreadReplies";

const LOAD_FAILURE =
  "以前の返信を読み込めませんでした。「以前の返信を表示」でもう一度お試しください";
const REFRESH_FAILURE =
  "最新の状態を確かめられないため、以前の返信を表示できませんでした。しばらくしてからもう一度お試しください";

class OlderRepliesDiscarded extends Error {}

function isAccessError(error: unknown): boolean {
  return isApiError(error) && [401, 403, 404].includes(error.status);
}

function rejectTransientBlock(block: QueryWriteBlock | null): void {
  if (block?.reason === "fetching") throw new Error(REFRESH_FAILURE);
  if (block?.reason === "error" && !isAccessError(block.error))
    throw new Error(REFRESH_FAILURE, { cause: block.error });
}

async function handleReadFailure(
  cause: unknown,
  queryClient: QueryClient,
  filter: { queryKey: ReturnType<typeof messageKeys.thread>; exact: boolean },
  isCurrent: () => boolean,
  onDenied: () => void,
  signal: AbortSignal,
): Promise<false> {
  if (!isCurrent()) return false;
  if (isApiError(cause)) {
    if (cause.status === 401 || cause.code === "SESSION_USER_MISMATCH")
      return false;
    if (cause.status === 403 || cause.status === 404) {
      const query = queryClient.getQueryCache().find<unknown, unknown>(filter);
      const thread = queryClient.getQueryData<ThreadRepliesData>(
        filter.queryKey,
      );
      if (query !== undefined && thread?.caseId == null) {
        discardDataOfFailedQuery(queryClient, filter.queryKey, {
          query,
          error: cause,
          signal,
        });
        return false;
      }
      onDenied();
      // 案件だけは通常の取得に拒否を届け、既存の資格の確かめに任せる。
      await queryClient.refetchQueries({ ...filter, type: "active" });
      const refreshed = queryClient.getQueryState(filter.queryKey);
      if (
        !isCurrent() ||
        refreshed === undefined ||
        isAccessError(refreshed.error)
      )
        return false;
    }
  }
  throw new Error(LOAD_FAILURE, { cause });
}

/** 古い返信を1ページだけ取得し、最新の返信と取得状態を保って足す。 */
export function useLoadOlderReplies(parentMessageId: string): {
  load: (signal?: AbortSignal) => Promise<boolean>;
  loading: boolean;
  errorMessage: string | undefined;
  discardedAfterReadFailure?: boolean;
} {
  const queryClient = useQueryClient();
  const detailStore = useRoomChangeRequestContext()?.store;
  const controllers = useRef(new Set<AbortController>());
  const active = useRef<{
    controller: AbortController;
    promise: Promise<boolean>;
  } | null>(null);
  useEffect(() => {
    const pending = controllers.current;
    return () => {
      for (const controller of pending) controller.abort();
      pending.clear();
      active.current = null;
    };
  }, [parentMessageId]);

  const { mutateAsync, isPending, error } = useMutation({
    retry: false,
    mutationFn: async (signal: AbortSignal): Promise<boolean> => {
      const key = messageKeys.thread(parentMessageId);
      const filter = { queryKey: key, exact: true };
      const before = findQueryWriteBlock(queryClient, key, {
        blockWhileFetching: false,
      });
      rejectTransientBlock(before);
      const cursor =
        queryClient.getQueryData<ThreadRepliesData>(key)?.olderCursor;
      if (before !== null || cursor == null || signal.aborted) return false;

      const session = captureSession(queryClient);
      const isSameRead = trackReadGeneration(queryClient, key);
      const belongsToSession = () =>
        !signal.aborted && isSameSession(queryClient, session);
      const isCurrent = () => belongsToSession() && isSameRead();
      if (!isCurrent()) return false;

      let page;
      try {
        page = await fetchOlderReplies(parentMessageId, cursor, { signal });
      } catch (cause) {
        return handleReadFailure(
          cause,
          queryClient,
          filter,
          isCurrent,
          () => detailStore?.expireSurface(`thread:${parentMessageId}`),
          signal,
        );
      }
      if (!belongsToSession()) return false;
      if (!isSameRead()) {
        const failure = queryClient.getQueryState(key)?.error;
        if (failure != null && !isAccessError(failure))
          throw new OlderRepliesDiscarded(REFRESH_FAILURE, { cause: failure });
        return false;
      }

      // 古い返信を足す前の一覧で上書きされるのを防ぐ。
      await queryClient.cancelQueries(filter);
      let written = false;
      const block = setQueryDataUnlessBlocked<ThreadRepliesData>(
        queryClient,
        key,
        (current) => {
          if (!isCurrent() || current?.olderCursor !== cursor) return undefined;
          written = true;
          return {
            ...current,
            replies: mergeMessages(page.items, current.replies),
            olderCursor: page.nextCursor,
          };
        },
        { blockWhileFetching: true },
      );
      rejectTransientBlock(block);
      return written;
    },
  });

  const load = useCallback(
    (externalSignal?: AbortSignal) => {
      if (externalSignal === undefined && active.current !== null)
        return active.current.promise;
      const controller = new AbortController();
      const pending = controllers.current;
      pending.add(controller);
      const signal =
        externalSignal === undefined
          ? controller.signal
          : AbortSignal.any([controller.signal, externalSignal]);
      // エラーは Mutation の状態から画面に出す。
      const promise = mutateAsync(signal)
        .then(
          (written) => written,
          () => false,
        )
        .finally(() => {
          pending.delete(controller);
          if (active.current?.controller === controller) active.current = null;
        });
      if (externalSignal === undefined)
        active.current = { controller, promise };
      return promise;
    },
    [mutateAsync],
  );

  return {
    load,
    loading: isPending,
    errorMessage: error?.message,
    discardedAfterReadFailure: error instanceof OlderRepliesDiscarded,
  };
}
