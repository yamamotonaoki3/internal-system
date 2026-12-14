// S-39 で、書き込みの拒否や一覧の行の消失の後に、資格と対象を確かめる（C-240 の 5、C-220。#506）。
// 画面全体（権限 ID が無い・1件の取得が 403）は守りが片付け、対象だけ管理できない（1件の取得が 404）はページがその対象を閉じる。
// 表示の制御であり、認可はサーバーが毎回行う。
import {
  isCancelledError,
  useQueryClient,
  type Mutation,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { linkAbort, useManagementAccess } from "../../management-access";
import { fetchAdminChannel } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";

/** S-39 から送った書き込みの印。資格を失ったら、この印の書き込み（理由・説明）だけを捨てる */
const channelManageMeta = (userId: string) => ({
  managementAccess: "channelManage",
  userId,
});

export const isChannelManageMutationOf =
  (userId: string) =>
  ({ options }: Mutation<unknown, Error, unknown, unknown>) =>
    options.meta?.managementAccess === "channelManage" &&
    options.meta.userId === userId;

export function useAdminChannelCheck() {
  const queryClient = useQueryClient();
  const { userId, signal, onForbidden, recheck } = useManagementAccess();
  // この画面の取得の合図。画面を離れたら（利用者の切り替えを含む）止めて、遅い応答を使わない
  const screen = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = linkAbort(signal);
    screen.current = controller;
    return () => {
      controller.abort();
      void queryClient.cancelQueries({
        queryKey: channelKeys.adminChecks(userId),
      });
    };
  }, [queryClient, signal, userId]);

  /** 1件の取得で、対象をまだ管理できるかを確かめる */
  const inspect = useCallback(
    async (channelId: string): Promise<"gone" | "kept" | "unknown"> => {
      // 画面を離れた後（書き込みの拒否の後の確かめが遅れて続く）は、新しい取得を始めない
      if (screen.current?.signal.aborted) return "unknown";
      try {
        await queryClient.fetchQuery({
          queryKey: channelKeys.adminCheck(userId, channelId),
          // 確かめに要るのは読めるかだけ。名前・説明はキャッシュに入れない
          queryFn: async ({ signal }) => {
            await fetchAdminChannel(channelId, signal);
            return true;
          },
          staleTime: 0,
          gcTime: 0,
          retry: false,
        });
        return "kept";
      } catch (error) {
        if (isCancelledError(error)) return "unknown";
        if (!isApiError(error)) {
          // 応答の形が合わないなど。確かめられないものとして扱い、記録する
          reportError(error);
          return "unknown";
        }
        if (error.code === "FORBIDDEN") onForbidden();
        // 確かめられなければ、今の表示と文のままにする
        return error.status === 404 ? "gone" : "unknown";
      }
    },
    [onForbidden, queryClient, userId],
  );

  /** 書き込みの拒否（403・404）の後の確かめ。対象だけ管理できないなら true */
  const isTargetLost = useCallback(
    async (channelId: string) => {
      if ((await recheck()).kind !== "kept") return false;
      return (await inspect(channelId)) === "gone";
    },
    [inspect, recheck],
  );

  /** 編集の「最新の内容を読み込む」。この取得の拒否は、応答のとおりに確定させる */
  const readLatest = useCallback(
    (channelId: string, onGone: (channelId: string) => void) =>
      fetchAdminChannel(channelId, screen.current?.signal ?? signal).catch(
        (error: unknown) => {
          if (isApiError(error)) {
            if (error.code === "FORBIDDEN") onForbidden();
            else if (error.status === 404) onGone(channelId);
          }
          throw error;
        },
      ),
    [onForbidden, signal],
  );

  return {
    userId,
    signal,
    meta: channelManageMeta(userId),
    inspect,
    isTargetLost,
    readLatest,
  };
}

type ListState = {
  isSuccess: boolean;
  isFetching: boolean;
  isPlaceholderData: boolean;
  dataUpdatedAt: number;
};

/** 名前を表示している対象の行が、取り直した一覧から消えていたら、1回だけ確かめる（F-29・F-30） */
export function useMissingChannelWatch({
  list,
  rowIds,
  watchedIds,
  inspect,
  onGone,
}: {
  list: ListState;
  rowIds: readonly string[];
  watchedIds: readonly (string | undefined)[];
  inspect: ReturnType<typeof useAdminChannelCheck>["inspect"];
  onGone: (channelId: string) => void;
}) {
  const checked = useRef(new Set<string>());
  const settled = list.isSuccess && !list.isFetching && !list.isPlaceholderData;
  useEffect(() => {
    if (!settled) return;
    for (const channelId of watchedIds) {
      if (channelId === undefined || rowIds.includes(channelId)) continue;
      const key = `${channelId}:${list.dataUpdatedAt}`;
      if (checked.current.has(key)) continue;
      checked.current.add(key);
      void inspect(channelId).then((result) => {
        if (result === "gone") onGone(channelId);
      });
    }
  });
}
