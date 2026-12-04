import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import {
  findQueryWriteBlock,
  setQueryDataUnlessBlocked,
  type QueryWriteBlock,
} from "../../../lib/query-write-guard";
import { fetchOlderReplies } from "../api/message-api";
import { messageKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";
import { mergeMessages } from "../merge-messages";
import { captureSession, isSameSession } from "./replace-message-reactions";
import type { ThreadRepliesData } from "./useThreadReplies";

const LOAD_FAILURE =
  "以前の返信を読み込めませんでした。「以前の返信を表示」でもう一度お試しください";
const REFRESH_FAILURE =
  "最新の状態を確かめられないため、以前の返信を表示できませんでした。しばらくしてからもう一度お試しください";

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
): Promise<false> {
  if (!isCurrent()) return false;
  if (isApiError(cause)) {
    if (cause.status === 401 || cause.code === "SESSION_USER_MISMATCH")
      return false;
    if (cause.status === 403 || cause.status === 404) {
      // 通常の取得にも拒否が届くようにし、案件の参加資格の確かめを共通の経路に任せる。
      await queryClient.refetchQueries({ ...filter, type: "active" });
      const thread = queryClient.getQueryState(filter.queryKey);
      if (!isCurrent() || thread === undefined || isAccessError(thread.error))
        return false;
    }
  }
  throw new Error(LOAD_FAILURE, { cause });
}

type LoadMode = "manual" | "automatic";

/** 古い返信を1ページだけ取得し、最新の返信と取得状態を保って足す。 */
export function useLoadOlderReplies(parentMessageId: string): {
  load: (mode?: LoadMode) => Promise<boolean>;
  loading: boolean;
  errorMessage: string | undefined;
} {
  const queryClient = useQueryClient();
  const active = useRef<{
    controller: AbortController;
    promise: Promise<boolean>;
  } | null>(null);
  useEffect(
    () => () => {
      active.current?.controller.abort();
      active.current = null;
    },
    [parentMessageId],
  );

  const { mutateAsync, isPending, error } = useMutation({
    retry: false,
    mutationFn: async ({
      signal,
      mode,
    }: {
      signal: AbortSignal;
      mode: LoadMode;
    }): Promise<boolean> => {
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
      const isCurrent = () =>
        !signal.aborted && isSameSession(queryClient, session);
      if (!isCurrent()) return false;

      let page;
      try {
        page = await fetchOlderReplies(parentMessageId, cursor, { signal });
      } catch (cause) {
        return handleReadFailure(cause, queryClient, filter, isCurrent);
      }
      if (!isCurrent()) return false;

      if (mode === "manual") {
        // 手動の操作では、古い返信を足す前の一覧で上書きされるのを防ぐ。
        await queryClient.cancelQueries(filter);
      } else if (queryClient.getQueryState(key)?.fetchStatus === "fetching") {
        // 次のページを自動で読むときは新着取得の完了を待ち、反映を繰り返し遅らせない。
        await queryClient.refetchQueries(
          { ...filter, type: "active" },
          { cancelRefetch: false },
        );
      }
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
    (mode: LoadMode = "manual") => {
      if (active.current !== null) return active.current.promise;
      const controller = new AbortController();
      // エラーは Mutation の状態から画面に出す。自動の読み進めはここで止める。
      const promise = mutateAsync({ signal: controller.signal, mode })
        .then(
          (written) => written,
          () => false,
        )
        .finally(() => {
          if (active.current?.controller === controller) active.current = null;
        });
      active.current = { controller, promise };
      return promise;
    },
    [mutateAsync],
  );

  return { load, loading: isPending, errorMessage: error?.message };
}
